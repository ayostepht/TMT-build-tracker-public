import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { builds, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import {
	addRun,
	mutateBuildSystem,
	setPartStatus,
	skipParts,
	undoRun,
	updateBuild
} from './actions';
import { markHandedOff } from './handoff';
import { createBuild } from './create';
import { loadBuildView } from './view';
import { onBuildEvents } from './test-helpers';
import { describeActivity } from '#lib/domain/activity.ts';

let db: Db;
let id: string;

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: 'org1', name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	await db.insert(user).values({ id: 'owner', name: 'Owner', email: 'o@example.test' });
	await db.insert(member).values({
		id: 'm1',
		organizationId: 'org1',
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
	id = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'B' },
		'owner'
	);
});

const view = async () => (await loadBuildView(db, id, 'owner'))!;
const phase = async () =>
	(await first(db.select({ p: builds.phase }).from(builds).where(eq(builds.id, id))))!.p;
const printAll = async () => {
	for (const p of (await view()).parts)
		await setPartStatus(db, id, 'owner', p.slug, { status: 'Printed' });
};
const lastActivity = async () => (await view()).activity[0];
/** All printed and handed off: a finished build. */
async function finish() {
	await printAll();
	await markHandedOff(db, id, 'owner', { handedOffOn: '2026-11-03' });
	expect(await phase()).toBe('done');
}

describe('a finished build reopens when something is left to print', () => {
	it('a part set back to To print flips done to printing, in the same activity row', async () => {
		await finish();
		const events = onBuildEvents(id);
		const slug = (await view()).parts[0].slug;
		await setPartStatus(db, id, 'owner', slug, { status: 'To print' });
		expect(await phase()).toBe('printing');
		expect((await view()).build.phase).toBe('printing');
		const a = await lastActivity();
		expect(a.kind).toBe('part.status');
		expect(a.payload).toMatchObject({ slug, to: 'To print', reopened: true });
		expect(describeActivity(a, await view())).toMatch(
			/and the build moved back to the printing phase$/
		);
		expect(events.filter((e) => e.type === 'changed')).toHaveLength(1);
		// the handoff record is kept
		expect((await view()).handoff?.handedOffOn).toBe('2026-11-03');
	});

	it('a part set to Printing flips it too', async () => {
		await finish();
		await setPartStatus(db, id, 'owner', (await view()).parts[0].slug, { status: 'Printing' });
		expect(await phase()).toBe('printing');
	});

	it('undo of a print log flips it', async () => {
		const slug = (await view()).parts[0].slug;
		for (const p of (await view()).parts.slice(1))
			await setPartStatus(db, id, 'owner', p.slug, { status: 'Printed' });
		const before = (await view()).state[slug];
		const snap = {
			slug,
			status: before.status,
			startedAt: before.startedAt,
			printedOn: before.printedOn,
			runEstSeconds: before.runEstSeconds,
			comps: before.comps
		};
		const { runId } = await addRun(db, id, 'owner', {
			plateNumber: null,
			partSlug: slug,
			date: '2026-01-01',
			result: 'Success',
			grams: 10,
			hours: 1,
			note: ''
		});
		await markHandedOff(db, id, 'owner', {});
		expect(await phase()).toBe('done');
		await undoRun(db, id, 'owner', runId, { parts: [snap] });
		expect(await phase()).toBe('printing');
		expect((await lastActivity()).payload).toMatchObject({ reopened: true });
	});

	it('un-skipping a part that is not printed flips it', async () => {
		const slug = (await view()).parts[0].slug;
		await setPartStatus(db, id, 'owner', slug, { status: 'To print' });
		await skipParts(db, id, 'owner', { slugs: [slug], skip: true });
		await printAll();
		await markHandedOff(db, id, 'owner', {});
		expect(await phase()).toBe('done');
		await skipParts(db, id, 'owner', { slugs: [slug], skip: false });
		expect(await phase()).toBe('printing');
		expect((await lastActivity()).kind).toBe('part.restore');
	});

	it('a mutation that leaves nothing to print does not flip it', async () => {
		await finish();
		const n = (await view()).activity.length;
		await setPartStatus(db, id, 'owner', (await view()).parts[0].slug, { status: 'Printed' });
		await updateBuild(db, id, 'owner', { name: 'Renamed' });
		expect(await phase()).toBe('done');
		expect((await view()).activity.some((a) => a.payload?.reopened)).toBe(false);
		expect((await view()).activity.length).toBeGreaterThan(n - 1);
	});
});

describe('the phase is not forced', () => {
	it('a handoff with parts left stays done', async () => {
		await setPartStatus(db, id, 'owner', (await view()).parts[0].slug, { status: 'To print' });
		await markHandedOff(db, id, 'owner', {});
		expect(await phase()).toBe('done');
		expect((await lastActivity()).payload?.reopened).toBeUndefined();
	});

	it('setting the phase to done by hand with parts left stays done', async () => {
		await updateBuild(db, id, 'owner', { phase: 'done' });
		expect(await phase()).toBe('done');
		expect((await lastActivity()).payload).not.toHaveProperty('reopened');
	});

	it('a part change on a done build with parts already left does not touch the phase', async () => {
		await updateBuild(db, id, 'owner', { phase: 'done' });
		await setPartStatus(db, id, 'owner', (await view()).parts[0].slug, { status: 'Printed' });
		expect(await phase()).toBe('done');
	});

	it('other phases never move', async () => {
		await printAll();
		await updateBuild(db, id, 'owner', { phase: 'assembly' });
		await setPartStatus(db, id, 'owner', (await view()).parts[0].slug, { status: 'To print' });
		expect(await phase()).toBe('assembly');
	});

	it('setting the phase by hand on a finished build is respected', async () => {
		await finish();
		await updateBuild(db, id, 'owner', { phase: 'assembly' });
		expect(await phase()).toBe('assembly');
		expect((await view()).activity.some((a) => a.payload?.reopened)).toBe(false);
	});
});

describe('system mutations', () => {
	it('a system mutation reopens a finished build and tags the row', async () => {
		await finish();
		const slug = (await view()).parts[0].slug;
		await mutateBuildSystem(db, id, 'owner', 'Printer', () => ({
			kind: 'part.status',
			patches: [{ slug, status: 'Printing' }],
			payload: { slug, to: 'Printing' }
		}));
		expect(await phase()).toBe('printing');
		expect((await lastActivity()).payload).toMatchObject({ reopened: true, by: 'Printer' });
	});

	it('a skipped outcome neither reopens nor writes', async () => {
		await finish();
		const n = (await view()).activity.length;
		await mutateBuildSystem(db, id, 'owner', 'Printer', () => ({ kind: 'noop', skip: true }));
		expect(await phase()).toBe('done');
		expect((await view()).activity.length).toBe(n);
	});
});
