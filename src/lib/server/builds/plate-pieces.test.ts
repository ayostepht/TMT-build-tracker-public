/**
 * A part split over two plates (Harness and Straps: 9 pieces, 4 on plate 18, 5 on plate 90): each plate
 * is started, logged and undone on its own pieces; the part is Printed when its last piece is ticked.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ApiError } from '../access';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { activity, buildPlates, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, deleteRun, printingAction, undoRun } from './actions';
import { setPartPieces } from './part-pieces';
import { createBuild } from './create';
import { loadBuildView } from './view';
import { describeActivity } from '../../domain/activity';
import { snapshotParts } from '../../domain/logrun';
import { platePartProgress, platePieces } from '../../domain/plate-pieces';
import { plateGrams, unitLeft, units } from '../../domain/accounting';

let db: Db;
let templateId: string;
const orgId = 'org1';
const H = 'harness';
const A = [0, 1, 2, 3];
const B = [4, 5, 6, 7, 8];

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	for (const u of ['owner', 'viewer']) {
		await db.insert(user).values({ id: u, name: `User ${u}`, email: `${u}@example.test` });
		await db
			.insert(member)
			.values({ id: `m-${u}`, organizationId: orgId, userId: u, role: u, createdAt: new Date() });
	}
});

/** A build whose plate 18 holds the harness, plus a second plate 90 holding it too. */
async function mkSplit(assign = true) {
	const id = await createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name: 'B', kind: 'build' },
		'owner'
	);
	const row = (await first(
		db
			.select()
			.from(buildPlates)
			.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, 18)))
	))!;
	const { id: _id, ...rest } = row as typeof row & { id?: unknown };
	void _id;
	await db.insert(buildPlates).values({ ...rest, number: 90, name: 'Second plate' } as typeof row);
	if (assign) await save(id, { 18: A, 90: B });
	return id;
}
const save = async (id: string, assignment: Record<number, number[]> | null) =>
	await setPartPieces(db, id, 'owner', { slug: H, assignment });
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const status = async (fn: () => unknown) => {
	try {
		await fn();
	} catch (e) {
		return (e as ApiError).status;
	}
	return 0;
};
const ticked = async (id: string) =>
	Object.entries((await view(id)).state[H].comps)
		.filter(([, v]) => v)
		.map(([k]) => Number(k))
		.sort((a, b) => a - b);
const startPlate = async (id: string, plateNumber: number) =>
	await printingAction(db, id, 'owner', { action: 'start', slugs: [H], plateNumber });
const logPlate = async (id: string, plateNumber: number, result = 'Success') =>
	await addRun(db, id, 'owner', {
		plateNumber,
		date: '2026-01-02',
		result,
		hours: 1,
		grams: 40,
		note: ''
	});

describe('assigning pieces to plates', () => {
	it('stores the assignment, writes an activity row and reads back per plate', async () => {
		const id = await mkSplit();
		const v = await view(id);
		expect(platePieces(v, 18, H)).toEqual(A);
		expect(platePieces(v, 90, H)).toEqual(B);
		const row = (await db.select().from(activity).where(eq(activity.buildId, id))).pop()!;
		expect(row.kind).toBe('plate.pieces');
		expect(
			describeActivity({ ...row, at: row.at.toISOString(), userName: 'Ann' } as never, v)
		).toMatch(/plate 18 has 4 pieces.*plate 90 has 5 pieces/);
	});
	it('refuses an incomplete or doubled assignment, a viewer, a non-holding plate and a printing part', async () => {
		const id = await mkSplit(false);
		expect(await status(() => save(id, { 18: A, 90: [4, 5] }))).toBe(400);
		expect(await status(() => save(id, { 18: A, 90: [3, 4, 5, 6, 7, 8] }))).toBe(400);
		expect(await status(() => save(id, { 18: A }))).toBe(400);
		expect(await status(() => save(id, { 18: A, 77: B }))).toBe(400);
		expect(
			await status(() => setPartPieces(db, id, 'viewer', { slug: H, assignment: { 18: A, 90: B } }))
		).toBe(403);
		await save(id, { 18: A, 90: B });
		await startPlate(id, 18);
		expect(await status(() => save(id, null))).toBe(400);
	});
	it('refuses malformed bodies and drafts', async () => {
		const id = await mkSplit(false);
		const bad = (body: unknown) => status(() => setPartPieces(db, id, 'owner', body));
		expect(await bad(null)).toBe(400);
		expect(await bad({ slug: 'nope', assignment: null })).toBe(400);
		expect(await bad({ slug: H })).toBe(400);
		expect(await bad({ slug: H, assignment: [] })).toBe(400);
		expect(await bad({ slug: H, assignment: { 18: A, 90: [4.5, 5, 6, 7, 8] } })).toBe(400);
		expect(await bad({ slug: H, assignment: { 18: A, 90: 'x' } })).toBe(400);
		expect(await bad({ slug: H, assignment: { 18: A, '9x': B } })).toBe(400);
		expect(
			await bad({ slug: H, assignment: { 18: A, 90: Array.from({ length: 9999 }, (_, i) => i) } })
		).toBe(400);
		const draft = await createBuild(
			db,
			{ organizationId: orgId, templateId, designId: null, name: 'D', kind: 'draft' },
			'owner'
		);
		expect(
			await status(() =>
				setPartPieces(db, draft, 'owner', { slug: H, assignment: { 18: A, 90: B } })
			)
		).toBe(400);
	});
	it('can be cleared back to the whole part on every plate', async () => {
		const id = await mkSplit();
		await save(id, null);
		expect(platePieces(await view(id), 18, H)).toBeNull();
		expect(platePartProgress(await view(id), 18, H)).toBeNull();
	});
});

describe('a plate of a split part', () => {
	it('starts as a piece print of its own pieces and refuses the other plate meanwhile', async () => {
		const id = await mkSplit();
		await startPlate(id, 18);
		expect((await view(id)).state[H].printingComps).toEqual(A);
		expect(platePartProgress(await view(id), 18, H)?.status).toBe('Printing');
		expect(platePartProgress(await view(id), 90, H)?.status).toBe('To print');
		expect(await status(() => startPlate(id, 90))).toBe(400);
	});
	it('Success on one plate prints that plate only; the second completes the part', async () => {
		const id = await mkSplit();
		await startPlate(id, 18);
		await logPlate(id, 18);
		let v = await view(id);
		expect(await ticked(id)).toEqual(A);
		expect(v.state[H].status).toBe('To print');
		expect(platePartProgress(v, 18, H)).toMatchObject({ status: 'Printed', done: 4, of: 4 });
		expect(platePartProgress(v, 90, H)).toMatchObject({ status: 'To print', done: 0, of: 5 });
		expect(v.runs.at(-1)).toMatchObject({ plateNumber: 18, partSlug: H, comps: A });
		await startPlate(id, 90);
		await logPlate(id, 90);
		v = await view(id);
		expect(v.state[H].status).toBe('Printed');
		expect(await ticked(id)).toEqual([...A, ...B]);
	});
	it('logs without a prior start too, and Failed flags only that plate', async () => {
		const id = await mkSplit();
		await logPlate(id, 90, 'Failed');
		const v = await view(id);
		expect(v.state[H].status).toBe('Reprint');
		expect(platePartProgress(v, 90, H)?.status).toBe('Reprint');
		expect(platePartProgress(v, 18, H)?.status).toBe('To print');
	});
	it('undo frees only that plate pieces (with the snapshot from before the log)', async () => {
		const id = await mkSplit();
		await startPlate(id, 18);
		await logPlate(id, 18);
		const before = snapshotParts(await view(id), [H]);
		const { runId, runIds } = await logPlate(id, 90);
		expect((await view(id)).state[H].status).toBe('Printed');
		await undoRun(db, id, 'owner', runId, { parts: before, runIds });
		expect(await ticked(id)).toEqual(A);
		expect((await view(id)).state[H].status).toBe('To print');
	});
	it('deleting a plate log recomputes from the run history', async () => {
		const id = await mkSplit();
		await logPlate(id, 18);
		const second = await logPlate(id, 90);
		await deleteRun(db, id, 'owner', second.runId);
		expect(await ticked(id)).toEqual(A);
		expect((await view(id)).state[H].status).toBe('To print');
	});
	it('an old whole-part log on a build without pieces replays unchanged', async () => {
		const id = await mkSplit(false);
		await logPlate(id, 18);
		expect((await view(id)).state[H].status).toBe('Printed');
		expect((await view(id)).runs.at(-1)?.comps ?? null).toBeNull();
		// assigning later does not rewrite that log: the part stays Printed, and a recompute keeps it
		await save(id, { 18: A, 90: B });
		const other = await logPlate(id, 90, 'Failed');
		await deleteRun(db, id, 'owner', other.runId);
		expect((await view(id)).state[H].status).toBe('Printed');
	});
});

describe('shares of a split part', () => {
	it('each plate takes its piece share of the part grams, and a done plate has nothing left', async () => {
		const id = await mkSplit();
		const v = await view(id);
		const whole = plateGrams(
			v,
			v.plates.find((p) => p.number === 18)!
		);
		const second = plateGrams(
			v,
			v.plates.find((p) => p.number === 90)!
		);
		expect(whole.total).toBeGreaterThan(0);
		expect(whole.total / (whole.total + second.total)).toBeCloseTo(4 / 9, 5);
		await startPlate(id, 18);
		await logPlate(id, 18);
		const v2 = await view(id);
		const u18 = units(v2).find((u) => u.plate === 18)!;
		const u90 = units(v2).find((u) => u.plate === 90)!;
		expect(unitLeft(v2, u18)).toBe(0);
		expect(unitLeft(v2, u90)).toBeCloseTo(
			plateGrams(
				v2,
				v2.plates.find((p) => p.number === 90)!
			).perRun,
			5
		);
	});
});
