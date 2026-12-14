import { beforeEach, describe, expect, it, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { ApiError } from '../access';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildStatsSummary, workspaceStats } from '#lib/domain/stats.ts';
import {
	buildHandoff,
	builds,
	member,
	organization,
	printRuns,
	templates,
	user
} from '../db/schema';
import { loadBuildView } from '../builds/view';
import { createBuild } from '../builds/create';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, deleteBuild, setPartStatus } from '../builds/actions';
import { emitBuildEvent, noteWorkspaceChange } from '../events';
import {
	clearWorkspaceStatsCache,
	loadWorkspaceStats,
	STATS_CACHE_MAX,
	STATS_TTL_MS
} from './workspace';

let db: Db;
let templateId: string;
const NOW = new Date(2026, 10, 15, 12);

async function addOrg(id: string) {
	await db
		.insert(organization)
		.values({ id, name: `Chapter ${id}`, slug: id, createdAt: new Date() });
}
async function addMember(orgId: string, userId: string, role: string) {
	await db.insert(member).values({
		id: `m-${orgId}-${userId}`,
		organizationId: orgId,
		userId,
		role,
		createdAt: new Date()
	});
}
// `createdAt` is a SQL default (the real clock), and the stats window ends at NOW: a build created
// "today" would drop out of it once the real date passes NOW. Stamp builds a few days before NOW.
const CREATED = new Date(2026, 10, 5, 12);
const mk = async (orgId: string, name: string, kind: 'build' | 'draft' = 'build') => {
	const id = await createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name, kind },
		'owner'
	);
	await db.update(builds).set({ createdAt: CREATED }).where(eq(builds.id, id));
	return id;
};
async function addRuns(
	buildId: string,
	n: number,
	over: Partial<typeof printRuns.$inferInsert> = {}
) {
	await db.insert(printRuns).values(
		Array.from({ length: n }, (_, i) => ({
			buildId,
			plateNumber: (i % 20) + 1,
			date: `2026-11-${String((i % 14) + 1).padStart(2, '0')}`,
			result: i % 10 === 0 ? 'Failed' : 'Success',
			grams: 50,
			hours: 4,
			printer: i % 2 ? 'CC1' : 'CC2',
			...over
		}))
	);
}

// Cloning and dropping a database can wait on other test runs sharing the server: allow it.
afterEach(() => {
	vi.unstubAllEnvs();
	return dropTestDb(db);
}, 120_000);

beforeEach(async () => {
	clearWorkspaceStatsCache();
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await addOrg('org1');
	await addOrg('org2');
	for (const u of ['owner', 'editor', 'viewer', 'outsider']) {
		await db.insert(user).values({ id: u, name: `User ${u}`, email: `${u}@example.test` });
	}
	await addMember('org1', 'owner', 'owner');
	await addMember('org1', 'editor', 'editor');
	await addMember('org1', 'viewer', 'viewer');
	await addMember('org2', 'outsider', 'owner');
}, 120_000);

describe('loadWorkspaceStats', () => {
	it('every member role sees the workspace builds; an outsider gets a 404', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 5);
		for (const u of ['owner', 'editor', 'viewer']) {
			const w = await loadWorkspaceStats(db, 'org1', u, { now: NOW });
			expect(w.builds.map((b) => b.name)).toEqual(['Build A']);
			expect(w.kpis.hours.total).toBe(20);
		}
		await expect(loadWorkspaceStats(db, 'org1', 'outsider', { now: NOW })).rejects.toThrowError(
			expect.objectContaining({ status: 404 })
		);
		await expect(loadWorkspaceStats(db, 'org1', 'outsider', { now: NOW })).rejects.toThrow(
			ApiError
		);
		// another workspace's builds never show up
		expect((await loadWorkspaceStats(db, 'org2', 'outsider', { now: NOW })).builds).toEqual([]);
		await expect(loadWorkspaceStats(db, 'nope', 'owner', { now: NOW })).rejects.toThrow(ApiError);
	});

	it('leaves Studio drafts out', async () => {
		const draft = await mk('org1', 'A draft', 'draft');
		await addRuns(draft, 3);
		await mk('org1', 'Real build');
		const w = await loadWorkspaceStats(db, 'org1', 'viewer', { months: 6, now: NOW });
		expect(w.builds.map((b) => b.name)).toEqual(['Real build']);
		expect(w.kpis.hours.total).toBe(0);
	});

	it('counts a build as finished once it has a handoff date', async () => {
		const a = await mk('org1', 'Done one');
		await addRuns(a, 4);
		await db.insert(buildHandoff).values({ buildId: a, handedOffOn: '2026-11-10' });
		await mk('org1', 'Still going');
		const w = await loadWorkspaceStats(db, 'org1', 'owner', { now: NOW });
		expect(w.kpis.builds).toEqual({ total: 2, finished: 1, inProgress: 1 });
		expect(w.kpis.perChair).toMatchObject({ builds: 1, hours: 16 });
	});

	it('returns nothing personal', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 3, { userId: 'editor', note: 'secret note' });
		const json = JSON.stringify(await loadWorkspaceStats(db, 'org1', 'owner', { now: NOW }));
		for (const s of ['User editor', 'editor@example', 'secret note']) expect(json).not.toContain(s);
	});

	it('clamps months to 1-24 and defaults to 6', async () => {
		const m = async (months: unknown) =>
			(await loadWorkspaceStats(db, 'org1', 'owner', { months, now: NOW })).months;
		expect(await m(undefined)).toBe(6);
		expect(await m('abc')).toBe(6);
		expect(await m(0)).toBe(1);
		expect(await m('-5')).toBe(1);
		expect(await m('12')).toBe(12);
		expect(await m(1000)).toBe(24);
	});

	it('only counts runs inside the window', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 2, { date: '2026-11-01' });
		await addRuns(a, 2, { date: '2025-01-01' });
		expect(
			(await loadWorkspaceStats(db, 'org1', 'owner', { months: 1, now: NOW })).kpis.hours.total
		).toBe(8);
		expect(
			(await loadWorkspaceStats(db, 'org1', 'owner', { months: 24, now: NOW })).kpis.hours.total
		).toBe(16);
	});

	it('handles 50 builds with 500 runs each', async () => {
		vi.stubEnv('QUOTA_BUILDS_PER_WORKSPACE', 'off');
		for (let i = 0; i < 50; i++) await addRuns(await mk('org1', `Build ${i}`), 500);
		// Warm up once (statement preparation, JIT) so the timings are the steady cost.
		await loadWorkspaceStats(db, 'org1', 'viewer', { now: NOW });

		// Reducing 50 loaded builds to the page: the part this module owns.
		const views = await Promise.all(
			(await db.select({ id: builds.id }).from(builds)).map((b) =>
				loadBuildView(db, b.id, 'viewer')
			)
		).then((vs) => vs.map((v) => v!));
		// Timings are the minimum of several repetitions: scheduler noise from a loaded machine only
		// ever adds time, so the minimum is the steady cost and still grows with an algorithmic
		// regression (a quadratic reduction is slower on every repetition).
		const minMs = async <T>(reps: number, fn: () => T | Promise<T>) => {
			let best = Infinity;
			let result!: T;
			for (let i = 0; i < reps; i++) {
				const t = performance.now();
				result = await fn();
				best = Math.min(best, performance.now() - t);
			}
			return { best, result };
		};
		const summaries = views.map(buildStatsSummary);
		const { best: reduceMs, result: w } = await minMs(7, () =>
			workspaceStats(summaries, { now: NOW })
		);

		// The whole call, including loadBuildView for every build (about 4 ms each before any runs):
		// cold each time, so the cache is dropped before every repetition.
		const { best: fullMs, result: full } = await minMs(2, () => {
			clearWorkspaceStatsCache();
			return loadWorkspaceStats(db, 'org1', 'viewer', { now: NOW });
		});
		const { best: warmMs } = await minMs(3, () =>
			loadWorkspaceStats(db, 'org1', 'viewer', { now: NOW })
		);

		expect(w.builds).toHaveLength(50);
		expect(full.kpis.hours.total).toBe(50 * 500 * 4);
		console.log(
			`workspace stats, 50 builds x 500 runs: reduce ${Math.round(reduceMs)} ms, full ${Math.round(fullMs)} ms, repeated ${warmMs.toFixed(1)} ms`
		);
		expect(reduceMs).toBeLessThan(100);
		// Measured about 600 ms idle on the dev machine, nearly all of it loadBuildView: the reduction target
		// (about 11 ms measured, budget 100) is for the reduction only. This budget catches a regression.
		expect(fullMs).toBeLessThan(4000);
		// Seeding 25,000 runs takes tens of seconds on a loaded machine: well over the 30 s default.
	}, 180_000);
});

describe('workspace stats cache', () => {
	afterEach(() => vi.useRealTimers());
	const hours = async (u = 'owner') =>
		(await loadWorkspaceStats(db, 'org1', u, { now: NOW })).kpis.hours.total;

	it('a repeated load reuses the summaries; a direct write with no event shows after the TTL', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 1);
		expect(await hours()).toBe(4);
		await addRuns(a, 1); // a writer that emits nothing
		expect(await hours()).toBe(4); // served from the cache
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + STATS_TTL_MS + 1);
		expect(await hours()).toBe(8);
	});

	const count = async () =>
		(await loadWorkspaceStats(db, 'org1', 'owner', { now: NOW })).kpis.builds.total;

	it('a new build shows at once, without waiting for the TTL', async () => {
		await mk('org1', 'Build A');
		expect(await count()).toBe(1);
		// the stats window ends at NOW; a build created on the real clock would fall outside it
		const id = await createBuild(
			db,
			{ organizationId: 'org1', templateId, designId: null, name: 'B' },
			'owner'
		);
		await db.update(builds).set({ createdAt: CREATED }).where(eq(builds.id, id));
		expect(await count()).toBe(2);
	});

	it('a deleted build shows at once, without waiting for the TTL', async () => {
		const a = await mk('org1', 'Build A');
		await mk('org1', 'Build B');
		expect(await count()).toBe(2);
		await deleteBuild(db, a, 'owner');
		expect(await count()).toBe(1);
	});

	it('noteWorkspaceChange drops the cache for a direct write', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 1);
		expect(await hours()).toBe(4);
		await addRuns(a, 1);
		expect(await hours()).toBe(4);
		noteWorkspaceChange();
		expect(await hours()).toBe(8);
	});

	it('a change through addRun / setPartStatus shows on the next load', async () => {
		const a = await mk('org1', 'Build A');
		expect(await hours()).toBe(0);
		const view = (await loadBuildView(db, a, 'owner'))!;
		await addRun(db, a, 'owner', {
			plateNumber: view.plates[0].number,
			date: '2026-11-10',
			result: 'Success',
			hours: 3,
			grams: 10
		});
		expect(await hours()).toBe(3);
		const printed = async () =>
			(await loadWorkspaceStats(db, 'org1', 'owner', { now: NOW })).builds[0].partsPrinted;
		const before = await printed();
		await setPartStatus(db, a, 'owner', view.parts[0].slug, {
			status: 'Printed',
			printedOn: '2026-11-11'
		});
		expect(await printed()).toBe(before + 1);
	});

	it('any build event drops the entries', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 1);
		expect(await hours()).toBe(4);
		await addRuns(a, 1);
		expect(await hours()).toBe(4);
		emitBuildEvent(a, { type: 'changed', kind: 'test', by: null, at: '' });
		expect(await hours()).toBe(8);
	});

	it('an event during a load leaves the entry stale: the next call reloads', async () => {
		const a = await mk('org1', 'Build A');
		await addRuns(a, 1);
		const racing = hours(); // load starts: generation captured
		await addRuns(a, 1);
		emitBuildEvent(a, { type: 'changed', kind: 'test', by: null, at: '' });
		await racing;
		expect(await hours()).toBe(8);
	});

	it('a non-member is refused with a warm cache, and another workspace gets nothing', async () => {
		await addRuns(await mk('org1', 'Build A'), 2);
		expect(await hours('owner')).toBe(8);
		expect(await hours('viewer')).toBe(8); // warm for owner, own entry for viewer
		await expect(hours('outsider')).rejects.toThrowError(expect.objectContaining({ status: 404 }));
		expect((await loadWorkspaceStats(db, 'org2', 'outsider', { now: NOW })).builds).toEqual([]);
		// the owner of org1 is not a member of org2 even though org1 is warm
		await expect(loadWorkspaceStats(db, 'org2', 'owner', { now: NOW })).rejects.toThrow(ApiError);
	});

	it('entries are per user and per database', async () => {
		await addRuns(await mk('org1', 'Build A'), 1);
		await hours('owner');
		await hours('viewer');
		await addRuns((await first(db.select({ id: builds.id }).from(builds)))!.id, 1);
		clearWorkspaceStatsCache('org1');
		expect(await hours('viewer')).toBe(8);
		// a second database with the same ids never sees the first one's entries
		const other = await createTestDb();
		try {
			await other
				.insert(organization)
				.values({ id: 'org1', name: 'X', slug: 'org1', createdAt: new Date() });
			await other.insert(user).values({ id: 'owner', name: 'o', email: 'o2@example.test' });
			await other.insert(member).values({
				id: 'm',
				organizationId: 'org1',
				userId: 'owner',
				role: 'owner',
				createdAt: new Date()
			});
			expect((await loadWorkspaceStats(other, 'org1', 'owner', { now: NOW })).builds).toEqual([]);
		} finally {
			await dropTestDb(other);
		}
	}, 120_000);

	it('stays bounded', async () => {
		await addRuns(await mk('org1', 'Build A'), 1);
		for (let i = 0; i < STATS_CACHE_MAX + 20; i++) {
			const id = `u${i}`;
			await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
			await addMember('org1', id, 'viewer');
			await loadWorkspaceStats(db, 'org1', id, { now: NOW });
		}
		expect(await hours('owner')).toBe(4);
	}, 120_000);
});
