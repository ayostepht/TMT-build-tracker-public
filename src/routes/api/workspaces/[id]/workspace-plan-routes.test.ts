import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '#lib/server/db/index.ts';
import { createTestDb, dropTestDb } from '#lib/server/db/testing.ts';
import {
	buildParts,
	builds,
	member,
	organization,
	printRuns,
	printers,
	templates,
	user
} from '#lib/server/db/schema.ts';
import { templateSeeds } from '#lib/server/seed/index.ts';
import { seedTemplates } from '#lib/server/seed/run.ts';
import { createBuild } from '#lib/server/builds/create.ts';
import {
	clearPlanUnitsCache,
	TtlMemo,
	orderBuilds,
	workspacePlanUnitsCached
} from '#lib/server/builds/plan-units.ts';
import { buildRows } from '#lib/server/builds/list.ts';
import {
	getPlannerBuildOrder,
	getPrinterSchedules,
	setPlannerBuildOrder,
	setPrinterSchedule
} from '#lib/server/org-settings.ts';
import { subscribePrinterEvents } from '#lib/server/printers/bus.ts';
import { GET as UNITS } from './plan-units/+server.ts';
import { PUT as ORDER } from './plan-order/+server.ts';

// One shared plan per workspace: other builds' plan units and the priority order. 401 anonymous, 404
// non-member, 403 viewer on the order, 403 demo on the order; drafts and finished builds are not in the
// plan; one workspace's builds, order and memo never reach another.

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<object>()),
	getDb: () => h.db
}));
const getDb = () => h.db as Db;

const ev = (as: string | null, org: string, body?: unknown, query = '') =>
	({
		request: new Request('http://x.test/api', {
			method: body === undefined ? 'GET' : 'PUT',
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: { 'content-type': 'application/json' }
		}),
		locals: { user: as ? { id: as, isDemo: as === 'demo' } : null },
		params: { id: org },
		url: new URL(`http://x.test/api${query}`)
	}) as never;
const code = async (p: Promise<Response> | Response) => (await p).status;
const json = async (p: Promise<Response> | Response) => (await p).json();

const ids: Record<string, string> = {};

beforeAll(async () => {
	const db = await createTestDb();
	h.db = db;
	await seedTemplates(db, templateSeeds);
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	for (const o of ['org1', 'org2'])
		await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
	for (const id of ['owner', 'editor', 'viewer', 'out', 'demo']) {
		await db
			.insert(user)
			.values({ id, name: id, email: `${id}@example.test`, isDemo: id === 'demo' });
		if (id !== 'out')
			await db.insert(member).values({
				id: `m-${id}`,
				organizationId: 'org1',
				userId: id,
				role: id === 'demo' ? 'editor' : id,
				createdAt: new Date()
			});
	}
	await db.insert(member).values({
		id: 'm-owner2',
		organizationId: 'org2',
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
	await db
		.insert(printers)
		.values({ id: 'p1', organizationId: 'org1', name: 'P1', kind: 'manual', host: 'manual' });
	const mk = async (key: string, org: string, name: string, kind?: 'draft') => {
		ids[key] = await createBuild(
			db,
			{ organizationId: org, templateId, designId: null, name, kind },
			'owner'
		);
	};
	await mk('A', 'org1', 'Chair A');
	await mk('B', 'org1', 'Chair B');
	await mk('C', 'org1', 'Chair C');
	await mk('draft', 'org1', 'Draft', 'draft');
	await mk('done', 'org1', 'Chair Done');
	await mk('other', 'org2', 'Elsewhere');
	// creation order A < B < C (the default order for builds that have not started)
	for (const [i, id] of [ids.A, ids.B, ids.C].entries())
		await db
			.update(builds)
			.set({ createdAt: new Date(Date.UTC(2026, 0, 1 + i)) })
			.where(eq(builds.id, id));
	// Chair Done: handed off with nothing left to print
	await db.update(buildParts).set({ status: 'Printed' }).where(eq(buildParts.buildId, ids.done));
	await db.update(builds).set({ phase: 'done' }).where(eq(builds.id, ids.done));
});

afterAll(async () => {
	await dropTestDb(getDb());
});

describe('GET /api/workspaces/[id]/plan-units', () => {
	it('anonymous 401, non-members and unknown workspaces 404, viewers may read', async () => {
		expect(await code(UNITS(ev(null, 'org1')))).toBe(401);
		expect(await code(UNITS(ev('out', 'org1')))).toBe(404);
		expect(await code(UNITS(ev('editor', 'org2')))).toBe(404);
		expect(await code(UNITS(ev('owner', 'nope')))).toBe(404);
		expect(await code(UNITS(ev('viewer', 'org1', undefined, `?exclude=${ids.A}`)))).toBe(200);
	});
	it('returns the other active builds tagged with build and priority; drafts, finished and the excluded build are left out', async () => {
		const r = await json(UNITS(ev('editor', 'org1', undefined, `?exclude=${ids.A}`)));
		const tagged = new Set(r.units.map((u: { buildId: string }) => u.buildId));
		expect(tagged).toEqual(new Set([ids.B, ids.C]));
		expect(r.units.length).toBeGreaterThan(0);
		for (const u of r.units) {
			expect(typeof u.buildName).toBe('string');
			expect(u.priority).toBe(u.buildId === ids.B ? 1 : 2);
		}
		expect(r.order).toEqual([
			{ id: ids.A, name: 'Chair A', self: true },
			{ id: ids.B, name: 'Chair B', self: false },
			{ id: ids.C, name: 'Chair C', self: false }
		]);
		expect(r.selfPriority).toBe(0);
		expect(r.truncated).toBe(false);
		// no printer secrets or other workspaces leak into the answer
		expect(JSON.stringify(r)).not.toContain('Elsewhere');
	});
	it("carries each unit's grams per filament and the filament stock of the other builds", async () => {
		const r = await json(UNITS(ev('editor', 'org1', undefined, `?exclude=${ids.A}`)));
		for (const u of r.units)
			for (const f of u.filaments) {
				expect(f.key).toMatch(/^b:[^:]+:/); // no Spoolman keys on the hosted site
				expect(typeof f.name).toBe('string');
			}
		expect(r.stock.length).toBeGreaterThan(0);
		// only the builds in the plan, never the caller's own build (the client reads its own view)
		const inPlan = new Set(r.stock.map((e: { key: string }) => e.key.split(':')[1]));
		expect(inPlan).toEqual(new Set([ids.B, ids.C]));
		for (const e of r.stock) {
			expect(e).toMatchObject({ notOnHand: false, backOn: null });
			expect(['number', 'object']).toContain(typeof e.haveG);
		}
	});
	it('a started build goes first by default, and the saved order wins over that', async () => {
		const db = getDb();
		await db.insert(printRuns).values({
			buildId: ids.C,
			plateNumber: 1,
			date: '2026-02-01',
			result: 'success',
			createdAt: new Date(Date.UTC(2026, 1, 1))
		});
		clearPlanUnitsCache(); // answers are memoised for a few seconds
		const rows = (await buildRows(db, ['org1'])).filter((r) => !r.finished);
		expect((await orderBuilds(db, 'org1', rows)).map((r) => r.id)).toEqual([ids.C, ids.A, ids.B]);
		let r = await json(UNITS(ev('owner', 'org1', undefined, `?exclude=${ids.A}`)));
		expect(r.selfPriority).toBe(1);
		expect(r.order.map((o: { id: string }) => o.id)).toEqual([ids.C, ids.A, ids.B]);
		await setPlannerBuildOrder(db, 'org1', [ids.B, ids.C]);
		clearPlanUnitsCache();
		r = await json(UNITS(ev('owner', 'org1', undefined, `?exclude=${ids.A}`)));
		expect(r.order.map((o: { id: string }) => o.id)).toEqual([ids.B, ids.C, ids.A]);
		expect(r.selfPriority).toBe(2);
		await setPlannerBuildOrder(db, 'org1', []);
	});
});

describe('PUT /api/workspaces/[id]/plan-order', () => {
	it('anonymous 401, non-member 404, viewer 403, demo 403, bad input 400', async () => {
		const body = { order: [ids.B, ids.A] };
		expect(await code(ORDER(ev(null, 'org1', body)))).toBe(401);
		expect(await code(ORDER(ev('out', 'org1', body)))).toBe(404);
		expect(await code(ORDER(ev('viewer', 'org1', body)))).toBe(403);
		expect(await code(ORDER(ev('demo', 'org1', body)))).toBe(403);
		expect(await code(ORDER(ev('editor', 'org1', {})))).toBe(400);
		expect(await code(ORDER(ev('editor', 'org1', { order: 'x' })))).toBe(400);
		expect(await code(ORDER(ev('editor', 'org1', { order: [5] })))).toBe(400);
		expect(await code(ORDER(ev('editor', 'org1', { order: Array(201).fill('x') })))).toBe(400);
		expect(await getPlannerBuildOrder(getDb(), 'org1')).toEqual([]);
	});
	it('saves for editors, drops foreign ids, keeps unsent saved ids after the sent ones, keeps printer schedules, emits an event', async () => {
		const db = getDb();
		const sched = { tz: 'UTC', windows: [{ days: [1], start: '07:00', end: '08:00' }] };
		await setPrinterSchedule(db, 'org1', 'p1', sched);
		const seen: string[] = [];
		const off = subscribePrinterEvents('org1', (e) => seen.push(e.type));
		const r = await json(
			ORDER(ev('editor', 'org1', { order: [ids.C, ids.A, ids.other, 'ghost'] }))
		);
		expect(r.order).toEqual([ids.C, ids.A]);
		const r2 = await json(ORDER(ev('owner', 'org1', { order: [ids.B] })));
		expect(r2.order).toEqual([ids.B, ids.C, ids.A]);
		off();
		expect(seen).toEqual(['config', 'config']);
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual([ids.B, ids.C, ids.A]);
		expect((await getPrinterSchedules(db, 'org1')).p1).toMatchObject({ tz: 'UTC' });
		// another workspace's order is untouched
		expect(await getPlannerBuildOrder(db, 'org2')).toEqual([]);
		// and the plan follows it
		const u = await json(UNITS(ev('owner', 'org1', undefined, `?exclude=${ids.A}`)));
		expect(u.order.map((o: { id: string }) => o.id)).toEqual([ids.B, ids.C, ids.A]);
	});
});

describe('caps', () => {
	it('answers for at most 10 other builds; later ones are left out whole and `truncated` is set', async () => {
		const db = getDb();
		const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
		await db
			.insert(organization)
			.values({ id: 'org3', name: 'org3', slug: 'org3', createdAt: new Date() });
		await db.insert(member).values({
			id: 'm-owner3',
			organizationId: 'org3',
			userId: 'owner',
			role: 'owner',
			createdAt: new Date()
		});
		const made: string[] = [];
		for (let i = 0; i < 12; i++)
			made.push(
				await createBuild(
					db,
					{ organizationId: 'org3', templateId, designId: null, name: `B${i}` },
					'owner'
				)
			);
		for (const [i, id] of made.entries())
			await db
				.update(builds)
				.set({ createdAt: new Date(Date.UTC(2026, 0, 1 + i)) })
				.where(eq(builds.id, id));
		const r = await json(UNITS(ev('owner', 'org3', undefined, `?exclude=${made[0]}`)));
		expect(r.truncated).toBe(true);
		const others = new Set(r.units.map((u: { buildId: string }) => u.buildId));
		expect(others.size).toBe(10);
		expect(others.has(made[11])).toBe(false);
		expect(r.order).toHaveLength(11); // the 10 others and this build
	});
});

describe('order pruning and the memo', () => {
	it('prunes saved ids of deleted builds and returns exactly what is stored', async () => {
		const db = getDb();
		await setPlannerBuildOrder(db, 'org1', ['gone1', ids.B, 'gone2', ids.C]);
		const r = await json(ORDER(ev('owner', 'org1', { order: [ids.A] })));
		expect(r.order).toEqual([ids.A, ids.B, ids.C]);
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual(r.order);
	});
	it('caps the stored list at 200 even when many saved ids are real', async () => {
		const r = await json(ORDER(ev('owner', 'org1', { order: [ids.C] })));
		expect(r.order.length).toBeLessThanOrEqual(200);
		expect(await getPlannerBuildOrder(getDb(), 'org1')).toEqual(r.order);
	});
	it('reuses an answer for a few seconds and the order PUT clears it', async () => {
		clearPlanUnitsCache();
		const q = `?exclude=${ids.A}`;
		const first = await json(UNITS(ev('owner', 'org1', undefined, q)));
		await setPlannerBuildOrder(getDb(), 'org1', [ids.C, ids.B, ids.A]); // behind the cache's back
		const again = await json(UNITS(ev('owner', 'org1', undefined, q)));
		expect(again.order).toEqual(first.order);
		await ORDER(ev('owner', 'org1', { order: [ids.C, ids.B, ids.A] }));
		const fresh = await json(UNITS(ev('owner', 'org1', undefined, q)));
		expect(fresh.order.map((o: { id: string }) => o.id)).toEqual([ids.C, ids.B, ids.A]);
	});
	it("the memo is keyed per workspace: another workspace never gets this one's answer", async () => {
		clearPlanUnitsCache();
		const db = getDb();
		const mine = await workspacePlanUnitsCached(db, 'org1', 'owner', ids.A, Date.now());
		const theirs = await workspacePlanUnitsCached(db, 'org2', 'owner', ids.A, Date.now());
		expect(mine.order.some((o) => o.id === ids.B)).toBe(true);
		expect(theirs.order.some((o) => o.id === ids.B)).toBe(false);
		expect(theirs.order.some((o) => o.id === ids.other)).toBe(true);
	});
	it('a very long exclude id is ignored (it cannot widen the memo)', async () => {
		const r = await json(UNITS(ev('owner', 'org1', undefined, `?exclude=${'x'.repeat(500)}`)));
		expect(r.order.some((o: { self: boolean }) => o.self)).toBe(false);
	});
	it('an exclude that is not a build of this workspace shares the no-exclude entry', async () => {
		clearPlanUnitsCache();
		const db = getDb();
		const none = await workspacePlanUnitsCached(db, 'org1', 'owner', null, Date.now());
		const foreign = await workspacePlanUnitsCached(db, 'org1', 'owner', ids.other, Date.now());
		const junk = await workspacePlanUnitsCached(db, 'org1', 'owner', 'nope', Date.now());
		expect(foreign).toBe(none);
		expect(junk).toBe(none);
		// a real build of the workspace gets its own entry
		expect(await workspacePlanUnitsCached(db, 'org1', 'owner', ids.A, Date.now())).not.toBe(none);
	});
	it('concurrent misses for one key share one computation', async () => {
		clearPlanUnitsCache();
		const db = getDb();
		const [a, b] = await Promise.all([
			workspacePlanUnitsCached(db, 'org1', 'owner', ids.A, Date.now()),
			workspacePlanUnitsCached(db, 'org1', 'editor', ids.A, Date.now())
		]);
		expect(a).toBe(b);
	});
});

describe('TtlMemo', () => {
	it('evicts the oldest entries when full, never everything, and drops expired ones first', () => {
		const m = new TtlMemo<number>(1000, 3);
		m.set('org1\u0001a', 1, 0);
		m.set('org2\u0001a', 2, 10);
		m.set('org1\u0001b', 3, 20);
		m.set('org2\u0001b', 4, 30); // full: the oldest goes, the rest stay
		expect(m.keys()).toEqual(['org2\u0001a', 'org1\u0001b', 'org2\u0001b']);
		m.set('org1\u0001c', 5, 1015); // org2:a is past its TTL and goes; the others stay
		expect(m.keys()).toEqual(['org1\u0001b', 'org2\u0001b', 'org1\u0001c']);
		expect(m.get('org1\u0001b', 1015)).toBe(3);
		expect(m.get('org1\u0001b', 1021)).toBeUndefined(); // past its TTL
	});
	it('a refreshed key becomes the newest; clear(prefix) only drops that workspace', () => {
		const m = new TtlMemo<number>(1000, 3);
		m.set('o1\u0001a', 1, 0);
		m.set('o2\u0001a', 2, 1);
		m.set('o1\u0001a', 3, 2);
		expect(m.keys()).toEqual(['o2\u0001a', 'o1\u0001a']);
		m.clear('o1\u0001');
		expect(m.keys()).toEqual(['o2\u0001a']);
	});
});
