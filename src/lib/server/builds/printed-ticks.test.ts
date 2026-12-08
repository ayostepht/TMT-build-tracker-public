/**
 * A part that is Printed shows all its pieces ticked, by every path that ends there (status badge, part log,
 * plate log), and goes back to its hand ticks when put back to To print; a plate that prints twice ticks
 * each run's half. Tires: the geometry holds 8, the kit total (and the pieces) are 16.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildPlates, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, deleteRun, setPartStatus, updatePart } from './actions';
import { createBuild } from './create';
import { loadBuildView } from './view';

let db: Db;
let id: string;
const T = 'tires';

afterEach(() => dropTestDb(db));
beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	const tid = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db.insert(organization).values({ id: 'o', name: 'T', slug: 't', createdAt: new Date() });
	await db.insert(user).values({ id: 'u', name: 'U', email: 'u@e.test', createdAt: new Date() });
	await db
		.insert(member)
		.values({ id: 'm', organizationId: 'o', userId: 'u', role: 'owner', createdAt: new Date() });
	id = await createBuild(
		db,
		{ organizationId: 'o', templateId: tid, designId: null, name: 'B' },
		'u'
	);
});

const view = async () => (await loadBuildView(db, id, 'u'))!;
const ticked = async () =>
	Object.entries((await view()).state[T].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i));
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const printTwice = () =>
	db
		.update(buildPlates)
		.set({ runs: 2, source: 'arranged' })
		.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, 23)));

describe('the tires (16 pieces)', () => {
	it('start with 16 pieces to tick', async () => {
		expect((await view()).parts.find((p) => p.slug === T)!.components).toHaveLength(16);
	});

	it('the status badge ticks all 16, and To print takes the inherited ticks off again', async () => {
		await updatePart(db, id, 'u', T, { comp: { index: 2, on: true } });
		await setPartStatus(db, id, 'u', T, { status: 'Printed' });
		expect(await ticked()).toEqual(range(0, 16));
		await setPartStatus(db, id, 'u', T, { status: 'To print' });
		expect(await ticked()).toEqual([2]);
	});

	it('a part log (no plate) ticks all 16', async () => {
		await addRun(db, id, 'u', { date: '2026-03-01', result: 'Success', partSlug: T });
		expect((await view()).state[T].status).toBe('Printed');
		expect(await ticked()).toEqual(range(0, 16));
	});

	it('a plate log ticks all 16 (and the log may be deleted)', async () => {
		await addRun(db, id, 'u', { date: '2026-03-01', result: 'Success', plateNumber: 23 });
		expect(await ticked()).toEqual(range(0, 16));
		const rid = (await view()).runs[0].id;
		await deleteRun(db, id, 'u', rid);
		expect((await view()).state[T].status).toBe('To print');
		expect(await ticked()).toEqual([]);
	});

	it('a plate that prints twice: 8/16 after run 1, 16/16 after both, run 1 again after deleting run 2', async () => {
		await printTwice();
		await addRun(db, id, 'u', { date: '2026-03-01', result: 'Success', plateNumber: 23 });
		expect(await ticked()).toEqual(range(0, 8));
		await addRun(db, id, 'u', { date: '2026-03-02', result: 'Success', plateNumber: 23 });
		expect((await view()).state[T].status).toBe('Printed');
		expect(await ticked()).toEqual(range(0, 16));
		const second = (await view()).runs.find((r) => r.date === '2026-03-02')!;
		await deleteRun(db, id, 'u', second.id);
		expect(await ticked()).toEqual(range(0, 8));
		const firstRun = (await view()).runs[0];
		await deleteRun(db, id, 'u', firstRun.id);
		expect(await ticked()).toEqual([]);
	});
});

describe('another multi-piece part (harness, 9 pieces)', () => {
	it('the badge ticks all pieces too', async () => {
		await setPartStatus(db, id, 'u', 'harness', { status: 'Printed' });
		const s = (await view()).state.harness.comps;
		expect(Object.values(s).filter(Boolean)).toHaveLength(9);
	});
});
