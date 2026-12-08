/**
 * The ticks a whole-plate Success log newly sets are recorded (`domain/log-ticks.ts`, stored as `log:<i>`
 * keys inside `build_parts.comps`), so deleting that log or a hand "To print" clears exactly those ticks.
 * Covers the stored shape, old rows without a record, a second log, the toast Undo, an old client's
 * whole-map body and what the previous image reads from rows written here.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildParts, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, deleteRun, setPartStatus, undoRun, updatePart } from './actions';
import { createBuild } from './create';
import { loadBuildView } from './view';
import { snapshotParts } from '../../domain/logrun';
import { mergePieceTick, pieceTickError } from '../../domain/actions';

let db: Db;
let templateId: string;
let id: string;
const orgId = 'org1';
const H = 'harness';
const PLATE = 18;
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const day = { date: '2026-03-01', result: 'Success' as const, plateNumber: PLATE };

afterEach(() => dropTestDb(db));
beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Team', slug: 'team', createdAt: new Date() });
	await db.insert(user).values({ id: 'owner', name: 'Owen', email: 'owner@example.test' });
	await db.insert(member).values({
		id: 'm1',
		organizationId: orgId,
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
	id = await createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name: 'B' },
		'owner'
	);
});

const view = async () => (await loadBuildView(db, id, 'owner'))!;
const ticked = async () =>
	Object.entries((await view()).state[H].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i));
const logTicks = async () => (await view()).state[H].logTicks;
const stored = async () =>
	(await first(
		db
			.select({ comps: buildParts.comps })
			.from(buildParts)
			.where(and(eq(buildParts.buildId, id), eq(buildParts.partSlug, H)))
	))!.comps;
const setStored = async (comps: Record<string, boolean>, status = 'Printed') =>
	db
		.update(buildParts)
		.set({ comps, status, printedOn: status === 'Printed' ? '2026-03-01' : null })
		.where(and(eq(buildParts.buildId, id), eq(buildParts.partSlug, H)));
const tickBy = (index: number, on: boolean) =>
	updatePart(db, id, 'owner', H, { comp: { index, on } });

describe('what is stored', () => {
	it('a whole-plate log writes the record as boolean log:<i> keys beside the ticks, and the view hides them', async () => {
		await tickBy(0, true);
		await addRun(db, id, 'owner', day);
		const s = await stored();
		expect(Object.values(s).every((v) => v === true)).toBe(true);
		expect(Object.keys(s).filter((k) => !/^\d+$/.test(k))).toEqual(
			ALL.slice(1).map((i) => `log:${i}`)
		);
		const v = await view();
		expect(Object.keys(v.state[H].comps).every((k) => /^\d+$/.test(k))).toBe(true);
		expect(v.state[H].logTicks).toEqual(ALL.slice(1));
		expect(await ticked()).toEqual(ALL);
	});
});

describe('deleting the log', () => {
	it('keeps the ticks made by hand before it and clears the rest, the record included', async () => {
		await tickBy(0, true);
		await tickBy(3, true);
		const { runId } = await addRun(db, id, 'owner', day);
		await deleteRun(db, id, 'owner', runId);
		expect((await view()).state[H].status).toBe('To print');
		expect(await ticked()).toEqual([0, 3]);
		expect(await logTicks()).toBeUndefined();
		expect(Object.keys(await stored()).sort()).toEqual(['0', '3']);
	});

	it('an old-shape row (all ticked, no record) keeps its ticks, as before', async () => {
		const { runId } = await addRun(db, id, 'owner', day);
		await setStored(Object.fromEntries(ALL.map((i) => [String(i), true])));
		expect(await logTicks()).toBeUndefined();
		await deleteRun(db, id, 'owner', runId);
		expect((await view()).state[H].status).toBe('To print');
		expect(await ticked()).toEqual(ALL);
	});

	it('?recompute=0 leaves the part and the record as they are', async () => {
		const { runId } = await addRun(db, id, 'owner', day);
		await deleteRun(db, id, 'owner', runId, { recompute: false });
		expect((await view()).state[H].status).toBe('Printed');
		expect(await logTicks()).toEqual(ALL);
	});

	it('a second whole-plate log keeps the ticks and the record when the first goes; the last one clears them', async () => {
		const a = await addRun(db, id, 'owner', day);
		const b = await addRun(db, id, 'owner', { ...day, date: '2026-03-02' });
		await deleteRun(db, id, 'owner', a.runId);
		expect((await view()).state[H].status).toBe('Printed');
		expect(await ticked()).toEqual(ALL);
		expect(await logTicks()).toEqual(ALL);
		await deleteRun(db, id, 'owner', b.runId);
		expect(await ticked()).toEqual([]);
		expect(await logTicks()).toBeUndefined();
	});

	it("a piece unticked by hand leaves the record; ticked again it is the maker's own and stays", async () => {
		const { runId } = await addRun(db, id, 'owner', day);
		await tickBy(4, false);
		expect(await logTicks()).toEqual(ALL.filter((i) => i !== 4));
		await tickBy(4, true);
		await deleteRun(db, id, 'owner', runId);
		expect(await ticked()).toEqual([4]);
	});
});

describe('a hand "To print"', () => {
	it("clears the log's ticks, keeps the hand ones, and the log stays in the print log", async () => {
		await tickBy(1, true);
		await addRun(db, id, 'owner', day);
		await setPartStatus(db, id, 'owner', H, { status: 'To print' });
		const v = await view();
		expect(v.state[H].status).toBe('To print');
		expect(await ticked()).toEqual([1]);
		expect(v.state[H].logTicks).toBeUndefined();
		expect(v.runs).toHaveLength(1);
	});

	it('an old-shape row keeps its ticks', async () => {
		await addRun(db, id, 'owner', day);
		await setStored(Object.fromEntries(ALL.map((i) => [String(i), true])));
		await setPartStatus(db, id, 'owner', H, { status: 'To print' });
		expect(await ticked()).toEqual(ALL);
	});

	it('a hand Printed ticks every piece and records them, so a hand To print takes them off again', async () => {
		await setPartStatus(db, id, 'owner', H, { status: 'Printed' });
		expect(await ticked()).toEqual(ALL);
		expect(await logTicks()).toEqual(ALL);
		await setPartStatus(db, id, 'owner', H, { status: 'To print' });
		expect(await stored()).toEqual({});
	});
});

describe('toast Undo', () => {
	it('restores the snapshot and leaves no record; a later delete or To print has nothing to clear', async () => {
		await tickBy(2, true);
		const before = snapshotParts(await view(), [H]);
		const { runId } = await addRun(db, id, 'owner', day);
		await undoRun(db, id, 'owner', runId, { parts: before });
		expect((await view()).state[H].status).toBe('To print');
		expect(await ticked()).toEqual([2]);
		expect(await logTicks()).toBeUndefined();
		expect(await stored()).toEqual({ '2': true });
	});

	it("undoing a later log keeps the earlier log's record for the pieces still ticked", async () => {
		const first = await addRun(db, id, 'owner', day);
		const before = snapshotParts(await view(), [H]);
		const later = await addRun(db, id, 'owner', { ...day, date: '2026-03-02' });
		await undoRun(db, id, 'owner', later.runId, { parts: before });
		expect(await logTicks()).toEqual(ALL);
		await deleteRun(db, id, 'owner', first.runId);
		expect(await ticked()).toEqual([]);
	});
});

describe('writes that do not know the record', () => {
	it("an old client's whole-map body is accepted, a stray log: key in it is dropped, and the server keeps the record for the pieces still ticked", async () => {
		const { runId } = await addRun(db, id, 'owner', day);
		const v = await view();
		await updatePart(db, id, 'owner', H, {
			comps: { ...v.state[H].comps, '6': false, 'log:0': true }
		});
		expect(await logTicks()).toEqual(ALL.filter((i) => i !== 6));
		expect(Object.keys(await stored()).filter((k) => k.startsWith('log:'))).toHaveLength(8);
		await deleteRun(db, id, 'owner', runId);
		// the maker's own untick of 6 stays unticked, the rest of the log's ticks go
		expect(await ticked()).toEqual([]);
	});

	it('a single-piece tick (mergePieceTick) carries the record for the pieces still ticked', async () => {
		await addRun(db, id, 'owner', day);
		await tickBy(5, false);
		expect(await logTicks()).toEqual(ALL.filter((i) => i !== 5));
		expect(
			Object.keys(mergePieceTick(await view(), H, 5, true)).every((k) => /^\d+$/.test(k))
		).toBe(true);
	});

	it('pieces a Success piece run covers stay ticked and locked when the whole log goes', async () => {
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			partSlug: H,
			comps: [0, 1]
		});
		const whole = await addRun(db, id, 'owner', day);
		expect(await logTicks()).toEqual(ALL.slice(2));
		await deleteRun(db, id, 'owner', whole.runId);
		const v = await view();
		expect(v.state[H].status).toBe('To print');
		expect(await ticked()).toEqual([0, 1]);
		expect(pieceTickError(v, H, { '0': false })).not.toBeNull();
	});
});

describe('a record index past the part', () => {
	it('is dropped when the build loads, so a corrupt or crafted log:<i> key makes no phantom tick', async () => {
		await setStored({ '0': true, 'log:0': true, 'log:8': true, 'log:9': true, 'log:9999': true });
		expect(await logTicks()).toEqual([0, 8]);
		expect(await ticked()).toEqual([0]);
		await setStored({ 'log:50': true });
		expect(await logTicks()).toBeUndefined();
	});
});

describe('rollback to the previous image', () => {
	it('reads rows written here the way the old code does: only numeric keys are pieces, every value is a boolean', async () => {
		await tickBy(0, true);
		await addRun(db, id, 'owner', day);
		const s = await stored();
		// the previous image's whole-map and undo checks: booleans only, keys filtered by /^\d+$/ and the part's piece count
		expect(Object.values(s).every((v) => typeof v === 'boolean')).toBe(true);
		const pieces = Object.entries(s).filter(([k]) => /^\d+$/.test(k) && Number(k) < 9);
		expect(pieces.map(([k]) => Number(k))).toEqual(ALL);
		// its lookups are by piece index, so the extra keys are never read
		expect(ALL.every((i) => s[String(i)] === true)).toBe(true);
	});
});
