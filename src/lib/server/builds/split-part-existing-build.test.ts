/**
 * A multi-piece part (the harness, 9 pieces) on two uploaded plates of a build whose plates were stored before
 * `build_plates.part_pieces` existed (migration 0004): both rows hold `{}`, "the whole part on this plate".
 *
 * Reproduces what a maker sees on the Print tab when they "Keep my plates" with their slice, and pins what the
 * way out ("Pieces on this plate…" = `setPartPieces`) does from each starting state a real build can be in.
 * Tests marked BUG assert behaviour that is wrong today, so a fix has to change them on purpose. (The part row's
 * grams under a split part's plates, once a BUG here, now follow the plate's own figure: `partRowGrams`. The
 * stale-tick BUGs stay: stored rows cannot tell a hand tick from a log's, see the report of that change.)
 *
 * Server paths, by user action:
 *  - plate heading / solo part row "Printed" opens the log sheet and posts `addRun` (Success, plateNumber);
 *  - a part row's own status menu posts `setPartStatus` (POST /api/builds/[id]/parts/[slug]/status);
 *  - the toast "Undo" after a log posts `undoRun` with the part snapshot taken before the log;
 *  - deleting an entry of the print log is `deleteRun` (recompute).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildPlates, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { parseThreeMfBytes } from '../threemf';
import { makeProjectThreeMf } from '../threemf/fixtures';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { addRun, deleteRun, setPartStatus, undoRun } from './actions';
import { setPartPieces } from './part-pieces';
import { loadBuildView } from './view';
import {
	estTotal,
	partDoneOn,
	partGrams,
	partRowGrams,
	pieceRunGrams,
	plateGrams,
	unitUse,
	units
} from '../../domain/accounting';
import { loggedPieces, pieceTickError } from '../../domain/actions';
import { platePartProgress, platePieces, platePieceShare } from '../../domain/plate-pieces';
import { snapshotParts } from '../../domain/logrun';
import type { BuildView } from '../../domain/types';

let db: Db;
let templateId: string;
const orgId = 'org1';
const HARNESS = 'harness';

afterEach(async () => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Team', slug: 'team', createdAt: new Date() });
	await db
		.insert(user)
		.values({ id: 'owner', name: 'Owen', email: 'owner@example.test', createdAt: new Date() });
	await db.insert(member).values({
		id: 'm1',
		organizationId: orgId,
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
});

// the harness objects as the file names them: plate 1 holds pieces 0-3, plate 2 pieces 4-8
const PLATE_1 = [
	{ name: 'TMT3D - HARNESS RIGHT' },
	{ name: 'TMT3D - HARNESS LEFT' },
	{ name: 'TMT3D - BUCKLE HOLDER.step', instances: 5 },
	{ name: '3DTMT - HARNESS STRAP LONG' }
];
const PLATE_2 = [
	{ name: '3DTMT - HARNESS STRAP MEDIUM' },
	{ name: '3DTMT - HARNESS STRAP SHORT' },
	{ name: '3DTMT - LAP STRAP' },
	{ name: '3DTMT - STORAGE STRAP' },
	{ name: '3DTMT - FOOTREST STRAP', instances: 3 }
];
const FIRST = [0, 1, 2, 3];
const SECOND = [4, 5, 6, 7, 8];
const ALL = [...FIRST, ...SECOND];
const SPLIT = { slug: HARNESS, assignment: { 1: FIRST, 2: SECOND } };

const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const day = { date: '2026-03-01', result: 'Success' as const };

async function applyFile(id: string, grams: [number, number], mode: 'plates' | 'template') {
	const bytes = makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['TPU'],
		plates: [PLATE_1, PLATE_2].map((objects, i) => ({
			name: `Harness ${i + 1}`,
			prediction: 10000 * (i + 1),
			weight: grams[i],
			filaments: { 1: grams[i] },
			objects
		}))
	});
	const up = await createUpload(
		db,
		id,
		'owner',
		{ name: 'mine.3mf', size: bytes.length },
		await parseThreeMfBytes(bytes),
		await view(id)
	);
	const role = (await view(id)).parts.find((p) => p.slug === HARNESS)!.role;
	return applyUpload(db, id, 'owner', up.uploadId, {
		mapping: up.suggestions.mapping,
		filamentMap: { '1': role },
		mode
	});
}

/**
 * The state of a build made before pieces were recorded: "Use these plates" with no `partPieces` stores
 * `{}` on both plates, exactly what the migration left on the old rows. Plate 1 weighs 67 g, plate 2 120 g.
 */
async function oldBuild(grams: [number, number] = [67, 120]) {
	const id = await createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name: 'B' },
		'owner'
	);
	await applyFile(id, grams, 'plates');
	return id;
}

const stored = async (id: string) =>
	Object.fromEntries(
		(await db.select().from(buildPlates).where(eq(buildPlates.buildId, id))).map((r) => [
			r.number,
			r.partPieces
		])
	);
const ticked = (v: BuildView) =>
	Object.entries(v.state[HARNESS].comps ?? {})
		.filter(([, on]) => on)
		.map(([i]) => Number(i))
		.sort((a, b) => a - b);
const plateNo = (v: BuildView, n: number) => v.plates.find((p) => p.number === n)!;
/** What each plate's part row reads: its own progress, or null when the part is not split there. */
const progress = (v: BuildView) =>
	[1, 2].map((n) => {
		const p = platePartProgress(v, n, HARNESS);
		return p && { status: p.status, done: p.done, of: p.of };
	});
/** The grams of a part row under plate `n` (PartRow: `partRowGrams`), and where they come from. */
const rowGrams = (v: BuildView, n: number) => partRowGrams(v, plateNo(v, n), HARNESS).grams;
const used = (v: BuildView) =>
	Object.fromEntries(
		units(v)
			.filter((u) => u.plate)
			.map((u) => [u.plate, unitUse(v, u)])
	);

describe('the starting state: both plates hold the whole part', () => {
	it('stores {} on both plates; the part shows its whole grams under each', async () => {
		const id = await oldBuild();
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
		const v = await view(id);
		expect(v.parts.find((p) => p.slug === HARNESS)!.components).toHaveLength(9);
		expect(v.plates.map((p) => p.parts)).toEqual([[HARNESS], [HARNESS]]);
		expect(platePieces(v, 1, HARNESS)).toBeNull();
		expect(platePieces(v, 2, HARNESS)).toBeNull();
		// "187 g · from your slice" under both plates: the learned total of both file plates
		expect(partGrams(v, HARNESS)).toMatchObject({ total: 187, source: 'slice' });
		expect([1, 2].map((n) => rowGrams(v, n))).toEqual([187, 187]);
		// the plates' own file figures
		expect(v.plates.map((p) => plateGrams(v, p).total)).toEqual([67, 120]);
	});
});

describe('a. marking the part Printed from one plate marks it on both', () => {
	it('a plate-level Printed (a Success log on plate 1) leaves both plates Printed, with no per-plate progress', async () => {
		const id = await oldBuild();
		await addRun(db, id, 'owner', { ...day, plateNumber: 1 });
		const v = await view(id);
		expect(v.state[HARNESS].status).toBe('Printed');
		// the plate heading's "n/m printed" counts parts by status: 1/1 under both headings
		expect([1, 2].map((n) => partDoneOn(v, n, HARNESS))).toEqual([true, true]);
		expect([1, 2].map((n) => platePartProgress(v, n, HARNESS))).toEqual([null, null]);
		expect(ticked(v)).toEqual(ALL);
		// only plate 1 has a log; plate 2 is "done" through the part's status
		expect(v.runs.map((r) => r.plateNumber)).toEqual([1]);
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
	});

	it("the part row's own Printed (setPartStatus) does the same, without any log", async () => {
		const id = await oldBuild();
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'Printed' });
		const v = await view(id);
		expect(v.state[HARNESS].status).toBe('Printed');
		expect([1, 2].map((n) => partDoneOn(v, n, HARNESS))).toEqual([true, true]);
		expect([1, 2].map((n) => platePartProgress(v, n, HARNESS))).toEqual([null, null]);
		expect(v.runs).toEqual([]);
	});

	it('"Keep my plates" with the same two file plates gives each its own grams but records no pieces', async () => {
		const id = await oldBuild([60, 100]);
		const r = await applyFile(id, [67, 120], 'template');
		expect(r).toMatchObject({ mode: 'template', ownFigurePlates: 2 });
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
		const v = await view(id);
		expect(v.plates.map((p) => p.slicerGrams)).toEqual([67, 120]);
		expect(v.plates.map((p) => p.estSeconds)).toEqual([10000, 20000]);
		// so the part is still whole on both plates: nothing there says which pieces are on which plate
		expect(platePieces(v, 1, HARNESS)).toBeNull();
		expect(platePieces(v, 2, HARNESS)).toBeNull();
		expect([1, 2].map((n) => rowGrams(v, n))).toEqual([187, 187]);
	});
});

describe('b. the way out: undo Printed, record the pieces, print plate by plate', () => {
	it('after the log\'s Undo toast, "Pieces on this plate…" is accepted and each plate ticks only its own pieces', async () => {
		const id = await oldBuild();
		const before = snapshotParts(await view(id), [HARNESS]);
		const { runId } = await addRun(db, id, 'owner', { ...day, plateNumber: 1 });
		expect((await view(id)).state[HARNESS].status).toBe('Printed');
		await undoRun(db, id, 'owner', runId, { parts: before });
		let v = await view(id);
		expect(v.state[HARNESS].status).toBe('To print');
		expect(ticked(v)).toEqual([]);
		expect(v.runs).toEqual([]);

		await setPartPieces(db, id, 'owner', SPLIT);
		expect(await stored(id)).toEqual({ 1: { [HARNESS]: FIRST }, 2: { [HARNESS]: SECOND } });
		v = await view(id);
		expect(progress(v)).toEqual([
			{ status: 'To print', done: 0, of: 4 },
			{ status: 'To print', done: 0, of: 5 }
		]);

		// Printed on plate 1 only ticks plate 1's pieces
		await addRun(db, id, 'owner', { ...day, plateNumber: 1 });
		v = await view(id);
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'To print', done: 0, of: 5 }
		]);
		expect(ticked(v)).toEqual(FIRST);
		expect(v.state[HARNESS].status).not.toBe('Printed');
		expect(v.runs.map((r) => [r.plateNumber, r.partSlug, r.comps])).toEqual([[1, HARNESS, FIRST]]);
		expect([1, 2].map((n) => partDoneOn(v, n, HARNESS))).toEqual([true, false]);

		// and the part is Printed when the second plate is
		await addRun(db, id, 'owner', { ...day, plateNumber: 2 });
		v = await view(id);
		expect(v.state[HARNESS].status).toBe('Printed');
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'Printed', done: 5, of: 5 }
		]);
		expect(ticked(v)).toEqual(ALL);
	});

	it('the part row\'s "To print" (hand status) is also a clean way back when it was marked by hand', async () => {
		const id = await oldBuild();
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'Printed' });
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'To print' });
		await setPartPieces(db, id, 'owner', SPLIT);
		const v = await view(id);
		expect(progress(v)).toEqual([
			{ status: 'To print', done: 0, of: 4 },
			{ status: 'To print', done: 0, of: 5 }
		]);
	});
});

describe('c. awkward starting states', () => {
	it('the part is Printed by hand: the split is accepted and BOTH plates read Printed (4 of 4, 5 of 5) with nothing logged', async () => {
		const id = await oldBuild();
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'Printed' });
		await setPartPieces(db, id, 'owner', SPLIT);
		const v = await view(id);
		expect(await stored(id)).toEqual({ 1: { [HARNESS]: FIRST }, 2: { [HARNESS]: SECOND } });
		expect(v.state[HARNESS].status).toBe('Printed');
		expect(ticked(v)).toEqual([]);
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'Printed', done: 5, of: 5 }
		]);
		// no log, so both plates count as done on their estimate: 67 + 120, not doubled
		expect(v.runs).toEqual([]);
		expect(used(v)).toEqual({ 1: { kept: 67, lost: 0 }, 2: { kept: 120, lost: 0 } });
		// the way out from here is the part's own "To print": both plates go back together
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'To print' });
		expect(progress(await view(id))).toEqual([
			{ status: 'To print', done: 0, of: 4 },
			{ status: 'To print', done: 0, of: 5 }
		]);
	});

	it('a whole-plate Success log on plate 1 (no pieces): the split is accepted, both plates read Printed, the log stays whole and is not locked', async () => {
		const id = await oldBuild();
		await addRun(db, id, 'owner', { ...day, plateNumber: 1, grams: 67 });
		await setPartPieces(db, id, 'owner', SPLIT);
		const v = await view(id);
		expect(v.state[HARNESS].status).toBe('Printed');
		// the old log is not rewritten: still one plate-1 row naming no part and no pieces
		expect(v.runs.map((r) => [r.plateNumber, r.partSlug, r.comps, r.grams])).toEqual([
			[1, null, null, 67]
		]);
		// every piece is ticked (by that log), but none is locked: only logs with pieces lock ticks
		expect(ticked(v)).toEqual(ALL);
		expect(loggedPieces(v, HARNESS)).toEqual([]);
		expect(pieceTickError(v, HARNESS, { '0': false })).toBeNull();
		// plate 2 reads Printed (5 of 5) although nothing was ever logged for it
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'Printed', done: 5, of: 5 }
		]);
		// grams: plate 1 keeps what was logged, plate 2 its estimate; 187 in all, nothing doubled
		expect(used(v)).toEqual({ 1: { kept: 67, lost: 0 }, 2: { kept: 120, lost: 0 } });
	});

	it('BUG: deleting that whole-plate log from the print log leaves all 9 pieces ticked, so after the split both plates read Printed while the part is To print', async () => {
		const id = await oldBuild();
		const { runId } = await addRun(db, id, 'owner', { ...day, plateNumber: 1 });
		await deleteRun(db, id, 'owner', runId);
		let v = await view(id);
		expect(v.state[HARNESS].status).toBe('To print');
		// recompute puts the status back but keeps the ticks the whole-plate log made
		expect(ticked(v)).toEqual(ALL);
		await setPartPieces(db, id, 'owner', SPLIT);
		v = await view(id);
		expect(v.state[HARNESS].status).toBe('To print');
		// wrong: nothing is printed, yet each plate's own progress is "Printed" (and the headings count it done)
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'Printed', done: 5, of: 5 }
		]);
		expect([1, 2].map((n) => partDoneOn(v, n, HARNESS))).toEqual([true, true]);
	});

	it('BUG: a hand "To print" after a whole-plate log has the same stale ticks', async () => {
		const id = await oldBuild();
		await addRun(db, id, 'owner', { ...day, plateNumber: 1, grams: 67 });
		await setPartStatus(db, id, 'owner', HARNESS, { status: 'To print' });
		await setPartPieces(db, id, 'owner', SPLIT);
		const v = await view(id);
		expect(v.state[HARNESS].status).toBe('To print');
		expect(ticked(v)).toEqual(ALL);
		expect(progress(v)).toEqual([
			{ status: 'Printed', done: 4, of: 4 },
			{ status: 'Printed', done: 5, of: 5 }
		]);
		// the log still counts on plate 1 only: 67 kept there, plate 2 is "done" on the estimate
		expect(used(v)).toEqual({ 1: { kept: 67, lost: 0 }, 2: { kept: 120, lost: 0 } });
	});

	it("with the split recorded each plate's part row shows that plate's own file figure, as accounting counts it", async () => {
		const id = await oldBuild();
		await setPartPieces(db, id, 'owner', SPLIT);
		let v = await view(id);
		// the share by piece count is still what a plate WITHOUT a figure of its own would fall back to
		expect(platePieceShare(v, plateNo(v, 1), HARNESS)).toBeCloseTo(4 / 9);
		expect(platePieceShare(v, plateNo(v, 2), HARNESS)).toBeCloseTo(5 / 9);
		// but each plate has its file's figure: the part row agrees with it (67 and 120, not 83 and 104)
		expect([1, 2].map((n) => rowGrams(v, n))).toEqual([67, 120]);
		expect(partRowGrams(v, plateNo(v, 1), HARNESS)).toMatchObject({
			source: 'file',
			basis: 'plate'
		});
		// the plate's own figure (heading, accounting, printer match) is the file's: 67 and 120
		expect(v.plates.map((p) => plateGrams(v, p).total)).toEqual([67, 120]);
		expect(
			estTotal(
				v,
				units(v).find((u) => u.plate === 1)!
			)
		).toBe(67);
		expect(
			estTotal(
				v,
				units(v).find((u) => u.plate === 2)!
			)
		).toBe(120);
		// the log sheet's prefill for a piece print of a plate is the plate's figure too
		expect(pieceRunGrams(v, 1, HARNESS, FIRST)).toBe(67);
		expect(pieceRunGrams(v, 2, HARNESS, SECOND)).toBe(120);

		// logging both plates: 67 + 120 used, the 187 is not counted twice
		await addRun(db, id, 'owner', { ...day, plateNumber: 1 });
		await addRun(db, id, 'owner', { ...day, plateNumber: 2 });
		v = await view(id);
		expect(v.state[HARNESS].status).toBe('Printed');
		expect(used(v)).toEqual({ 1: { kept: 67, lost: 0 }, 2: { kept: 120, lost: 0 } });
	});
});
