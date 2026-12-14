/**
 * Hosted databases hold UNPINNED rows in `build_plate_plans` written by the retired "Accept plan". They are
 * ignored on read and NEVER deleted (rollback to the previous release still finds its accepted plans); a pin
 * on the same key turns such a row into the pin.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dropTestDb } from '../db/testing';
import { activity, buildPlatePlans } from '../db/schema';
import { plateSig } from '#lib/domain/plate-sig.ts';
import { assignPlanned } from './actions';
import { livePlannedPrinters } from './plan-live';
import { movePlate, swapPlates, unpinPlates } from './plan-moves';
import { clearPlanUnitsCache } from './plan-units';
import { makeWorld, type World } from './plan-world.fixture';
import { loadBuildView } from './view';

let w: World;
let A: string;
let B: string;
let x: number;
let y: number;
let z: number;
let b: number;
/** The plan row a legacy "Accept plan" wrote: unpinned, no manual place. */
const LEGACY_AT = new Date('2026-06-01T10:00:00.000Z');

const unpinnedRows = async () =>
	(await w.db.select().from(buildPlatePlans).where(eq(buildPlatePlans.pinned, false))).sort(
		(p, q) =>
			p.buildId.localeCompare(q.buildId) ||
			p.plateSig.localeCompare(q.plateSig) ||
			p.plateNumber - q.plateNumber
	);
const rowAt = async (buildId: string, plate: number) =>
	(await w.db.select().from(buildPlatePlans).where(eq(buildPlatePlans.buildId, buildId))).filter(
		(r) => r.plateNumber === plate && r.plateSig !== 'gone'
	);
const acts = async (id: string, kind: string) =>
	(await w.db.select().from(activity).where(eq(activity.buildId, id))).filter(
		(a) => a.kind === kind
	);
const sigOf = async (id: string, n: number, as = 'owner') =>
	plateSig(
		(await loadBuildView(w.db, id, as, { livePlan: false }))!.plates.find((p) => p.number === n)!
	);

beforeEach(async () => {
	w = await makeWorld({ builds: 2 });
	[A, B] = w.builds;
	[x, y, z] = w.plates.get(A)!;
	b = w.plates.get(B)![0];
	const legacy = async (id: string, n: number, printerId: string) =>
		w.db.insert(buildPlatePlans).values({
			buildId: id,
			plateSig: await sigOf(id, n),
			plateNumber: n,
			printerId,
			pinned: false,
			updatedBy: 'owner',
			updatedAt: LEGACY_AT
		});
	await legacy(A, x, 'p2');
	await legacy(A, y, 'p2');
	await legacy(B, b, 'p1');
	// a legacy row that matches no plate at all
	await w.db.insert(buildPlatePlans).values({
		buildId: A,
		plateSig: 'gone',
		plateNumber: 999,
		printerId: 'p1',
		pinned: false,
		updatedBy: 'owner',
		updatedAt: LEGACY_AT
	});
	clearPlanUnitsCache();
});
afterEach(() => dropTestDb(w.db));

describe('reading', () => {
	it('shows the pinned row printer and ignores the unpinned one (that plate follows the live plan)', async () => {
		const live = (await livePlannedPrinters(w.db, 'org1')).get(A)!;
		// the legacy row of `y` names the printer the live plan does NOT choose
		const notLive = live.get(y) === 'p1' ? 'p2' : 'p1';
		await w.db
			.update(buildPlatePlans)
			.set({ printerId: notLive })
			.where(and(eq(buildPlatePlans.buildId, A), eq(buildPlatePlans.plateNumber, y)));
		await w.db.insert(buildPlatePlans).values({
			buildId: A,
			plateSig: await sigOf(A, z),
			plateNumber: z,
			printerId: 'p2',
			pinned: true
		});
		clearPlanUnitsCache();
		const v = (await loadBuildView(w.db, A, 'owner'))!;
		const at = (n: number) => v.plates.find((p) => p.number === n)!;
		expect(at(z)).toMatchObject({ plannedPrinterId: 'p2', plannedPinned: true });
		expect(at(y).plannedPrinterId).toBe(live.get(y));
		expect(at(y).plannedPrinterId).not.toBe(notLive);
		expect(at(y).plannedPinned).toBeFalsy();
		expect(at(x).plannedPinned).toBeFalsy();
		// and they are not part of a pinned-only view either
		const pinned = (await loadBuildView(w.db, A, 'owner', { livePlan: false }))!;
		expect(pinned.plates.filter((p) => p.plannedPrinterId).map((p) => p.number)).toEqual([z]);
	});
});

describe('writing never deletes them', () => {
	it('assign, move, unpin and swap leave every legacy row byte for byte, except one turned into a pin', async () => {
		const before = await unpinnedRows();
		expect(before).toHaveLength(4);
		const same = (rows: typeof before, except: [string, number][] = []) =>
			rows.filter((r) => !except.some(([id, n]) => r.buildId === id && r.plateNumber === n));
		const stillThere = async (except: [string, number][] = []) =>
			expect(await unpinnedRows()).toEqual(same(before, except));

		// a pin on a plate that has no legacy row
		await assignPlanned(w.db, A, 'owner', { plates: [z], printerId: 'p1' });
		await stillThere();
		// a move of another plate; unpin it again; clear a pin through assign
		await movePlate(w.db, A, 'owner', {
			plate: w.plates.get(A)![3],
			printerId: 'p2',
			confirm: true
		});
		await stillThere();
		await unpinPlates(w.db, A, 'owner', { plates: [w.plates.get(A)![3]] });
		await stillThere();
		await assignPlanned(w.db, A, 'owner', { plates: [z], printerId: null });
		await stillThere();

		// a pin on the plate whose legacy row has the same key: that row becomes the pin
		await assignPlanned(w.db, A, 'owner', { plates: [x], printerId: 'p1' });
		await stillThere([[A, x]]);
		expect(await rowAt(A, x)).toHaveLength(1);
		expect((await rowAt(A, x))[0]).toMatchObject({ pinned: true, printerId: 'p1', pinPos: null });

		// a move over the second legacy row (no 23505), the third through a swap with the first
		await movePlate(w.db, A, 'owner', { plate: y, printerId: 'p1', confirm: true });
		await stillThere([
			[A, x],
			[A, y]
		]);
		expect((await rowAt(A, y))[0]).toMatchObject({ pinned: true, printerId: 'p1' });
		expect((await rowAt(A, y))[0].pinPos).not.toBeNull();
		await swapPlates(w.db, A, 'owner', {
			a: { plate: x, printerId: 'p2', after: null },
			b: { plate: b, buildId: B, printerId: 'p1', after: null },
			confirm: true
		});
		await stillThere([
			[A, x],
			[A, y],
			[B, b]
		]);
		expect(await rowAt(B, b)).toHaveLength(1);
		expect((await rowAt(B, b))[0]).toMatchObject({ pinned: true, printerId: 'p1' });
		// the row that matches no plate is still there, untouched
		const gone = (await unpinnedRows()).find((r) => r.plateSig === 'gone')!;
		expect(gone).toEqual(before.find((r) => r.plateSig === 'gone'));

		// unpinning everything removes only pins: the converted rows are gone (they were pins now), the rest stays
		await unpinPlates(w.db, A, 'owner', { plates: [x, y] });
		expect(await rowAt(A, x)).toHaveLength(0);
		expect((await unpinnedRows()).filter((r) => r.plateSig === 'gone')).toHaveLength(1);
	});

	it('a pin written over a legacy row works (no 23505) from every writer', async () => {
		await expect(
			assignPlanned(w.db, A, 'owner', { plates: [x, y], printerId: 'p1' })
		).resolves.toBeUndefined();
		expect((await rowAt(A, x))[0].pinned).toBe(true);
		expect((await rowAt(A, y))[0].pinned).toBe(true);
		await unpinPlates(w.db, A, 'owner', { plates: [x, y] });
		await expect(
			movePlate(w.db, A, 'owner', { plate: x, printerId: 'p1', confirm: true })
		).resolves.toBeDefined();
		await expect(
			swapPlates(w.db, A, 'owner', {
				a: { plate: y, printerId: 'p2', after: null },
				b: { plate: x, printerId: 'p1', after: null },
				confirm: true
			})
		).resolves.toBeDefined();
	});
});

describe('"nothing changed" does not count legacy rows as a change', () => {
	it('assign of what is already pinned, a clear of a plate with only a legacy row, an unpin of one: no activity row', async () => {
		await assignPlanned(w.db, A, 'owner', { plates: [z], printerId: 'p1' });
		const n = (await acts(A, 'plan.assign')).length;
		await assignPlanned(w.db, A, 'owner', { plates: [z], printerId: 'p1' }); // same pin again
		await assignPlanned(w.db, A, 'owner', { plates: [y], printerId: null }); // only a legacy row there
		await assignPlanned(w.db, A, 'owner', { plates: [y], printerId: 'p2', pinned: false });
		expect(await acts(A, 'plan.assign')).toHaveLength(n);
		await unpinPlates(w.db, A, 'owner', { plates: [y] });
		expect(await acts(A, 'plan.unpin')).toHaveLength(0);
		expect(await unpinnedRows()).toHaveLength(4);
	});

	it("a move on another build does not touch this build's legacy rows", async () => {
		await movePlate(w.db, B, 'owner', { plate: b, printerId: 'p2', confirm: true });
		const legacyA = (await unpinnedRows()).filter((r) => r.buildId === A);
		expect(legacyA).toHaveLength(3);
	});
});
