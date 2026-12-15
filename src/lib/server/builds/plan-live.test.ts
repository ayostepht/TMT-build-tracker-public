/**
 * The live plan on the server: a plate's planned printer follows the plan; only pins are saved. Hosted runs many
 * requests at once, so this also proves what the synchronous self-hosted code never had to: concurrent views
 * share one computation, workspaces never see each other's plan, a transaction never computes it, and a clear
 * during a computation keeps its (stale) answer out of the cache.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, Tx } from '../db';
import { dropTestDb } from '../db/testing';
import { printers } from '../db/schema';
import * as planner from '#lib/domain/planner.ts';
import { assignPlanned, setPartStatus } from './actions';
import { livePlannedPrinters } from './plan-live';
import { nextUpByPrinter } from '../../components/landing/next-up.ts';
import { clearPlanUnitsCache } from './plan-units';
import { makeWorld, type World } from './plan-world.fixture';
import { loadBuildView, loadBuildViewPinned } from './view';

let w: World;
afterEach(async () => {
	vi.restoreAllMocks();
	await dropTestDb(w.db);
});

const view = (id: string, as = 'owner', opts?: { livePlan?: boolean }) =>
	loadBuildView(w.db, id, as, opts).then((v) => v!);
const livePrinter = (v: { plates: { plannedPrinterId?: string | null }[] }) =>
	v.plates.filter((p) => p.plannedPrinterId);

describe('a failing live plan', () => {
	beforeEach(async () => {
		w = await makeWorld({ builds: 1 });
		clearPlanUnitsCache();
	});

	it('does not break the build view: pins only, one log line without ids, and the next read works again', async () => {
		const [b] = w.builds;
		const spy = vi.spyOn(planner, 'planPrints').mockImplementation(() => {
			throw new Error(`boom ${b} secret-token`);
		});
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const v = await view(b);
		expect(livePrinter(v)).toHaveLength(0);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0])).not.toMatch(/boom|secret-token|org1|p1/);
		spy.mockRestore();
		log.mockRestore();
		clearPlanUnitsCache();
		expect(livePrinter(await view(b)).length).toBeGreaterThan(0);
	});

	it('a failure is cached no longer than a success would be', async () => {
		const [b] = w.builds;
		const t0 = 1_800_000_000_000;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const spy = vi.spyOn(planner, 'planPrints').mockImplementationOnce(() => {
			throw new Error('boom');
		});
		expect((await livePlannedPrinters(w.db, 'org1', t0)).size).toBe(0);
		expect(spy).toHaveBeenCalledTimes(1);
		// still inside the TTL: the failed (empty) answer is reused, no new computation
		expect((await livePlannedPrinters(w.db, 'org1', t0 + 4_000)).size).toBe(0);
		expect(spy).toHaveBeenCalledTimes(1);
		// past the TTL: computed again, and now it works
		expect((await livePlannedPrinters(w.db, 'org1', t0 + 5_001)).get(b)?.size).toBeGreaterThan(0);
		expect(spy).toHaveBeenCalledTimes(2);
	});
});

describe('livePlannedPrinters and attachPlan', () => {
	beforeEach(async () => {
		w = await makeWorld({ builds: 1 });
		clearPlanUnitsCache();
	});

	it('an unpinned plate follows the live plan', async () => {
		const [b] = w.builds;
		const v = await view(b);
		const live = (await livePlannedPrinters(w.db, 'org1')).get(b);
		expect(live?.size).toBeGreaterThan(0);
		const planned = livePrinter(v);
		expect(planned.length).toBeGreaterThan(0);
		for (const p of planned as {
			number: number;
			plannedPrinterId: string;
			plannedPinned?: boolean;
		}[]) {
			expect(p.plannedPinned).toBeFalsy();
			expect(['p1', 'p2']).toContain(p.plannedPrinterId);
			expect(live!.get(p.number)).toBe(p.plannedPrinterId);
		}
	});

	it('a pin wins over the live plan, and unpinning hands the plate back to it', async () => {
		const [b] = w.builds;
		const n = (await view(b)).plates[0].number;
		const other = (await livePlannedPrinters(w.db, 'org1')).get(b)?.get(n) === 'p1' ? 'p2' : 'p1';
		await assignPlanned(w.db, b, 'owner', { plates: [n], printerId: other });
		const pinned = (await view(b)).plates.find((p) => p.number === n)!;
		expect(pinned).toMatchObject({ plannedPrinterId: other, plannedPinned: true });
		await assignPlanned(w.db, b, 'owner', { plates: [n], printerId: other, pinned: false });
		const back = (await view(b)).plates.find((p) => p.number === n)!;
		expect(back.plannedPinned).toBeFalsy();
		expect(back.plannedPrinterId).toBe((await livePlannedPrinters(w.db, 'org1')).get(b)?.get(n));
	});

	it('no printers, no live plan', async () => {
		await w.db.delete(printers);
		clearPlanUnitsCache();
		expect((await livePlannedPrinters(w.db, 'org1')).size).toBe(0);
		expect((await view(w.builds[0])).plates.every((p) => !p.plannedPrinterId)).toBe(true);
	});

	it("a plate waiting for a reprint is first in its printer's queue, and carries the plan rank", async () => {
		const [b] = w.builds;
		const last = (await view(b)).plates.at(-1)!;
		await setPartStatus(w.db, b, 'owner', last.parts[0], { status: 'Reprint' });
		clearPlanUnitsCache();
		const v = await view(b);
		const pl = v.plates.find((p) => p.number === last.number)!;
		expect(pl.plannedPrinterId).toBeTruthy();
		expect(pl.plannedRank).toBe(0);
		expect(nextUpByPrinter(v).find((e) => e.printer === pl.plannedPrinterId)?.plate.number).toBe(
			last.number
		);
	});

	it('the pinned loader and { livePlan: false } never compute the plan; a pin still shows', async () => {
		const [b] = w.builds;
		const n = w.plates.get(b)![0];
		await assignPlanned(w.db, b, 'owner', { plates: [n], printerId: 'p2' });
		clearPlanUnitsCache();
		const spy = vi.spyOn(planner, 'planPrints');
		for (const v of [
			await view(b, 'owner', { livePlan: false }),
			(await loadBuildViewPinned(w.db, b, 'owner'))!,
			(await w.db.transaction((tx) => loadBuildViewPinned(tx, b, 'owner')))!
		]) {
			expect(livePrinter(v).map((p) => (p as { number: number }).number)).toEqual([n]);
			expect(v.plates.find((p) => p.number === n)).toMatchObject({
				plannedPrinterId: 'p2',
				plannedPinned: true
			});
		}
		expect(spy).not.toHaveBeenCalled();
	});

	it('a transaction handle is refused by the type of loadBuildView, and by a cast at run time', async () => {
		// compile time: svelte-check fails this file if the next line stops being an error
		const never = (tx: Tx) =>
			// @ts-expect-error a transaction handle is not a pool: use loadBuildViewPinned
			loadBuildView(tx, w.builds[0], 'owner');
		expect(never).toBeTypeOf('function');
		// run time: even forced through a cast, a transaction gets pins only and never computes the plan
		const spy = vi.spyOn(planner, 'planPrints');
		const v = await w.db.transaction(
			async (tx) => (await loadBuildView(tx as unknown as Db, w.builds[0], 'owner'))!
		);
		expect(livePrinter(v)).toHaveLength(0);
		expect(spy).not.toHaveBeenCalled();
	});
});

describe('concurrent reads', () => {
	beforeEach(async () => {
		w = await makeWorld({ builds: 4, otherBuilds: 2 });
		clearPlanUnitsCache();
	});

	it.each([2, 10])(
		'%i concurrent views of builds of one workspace on a cold cache share one plan and all carry it',
		async (n) => {
			const spy = vi.spyOn(planner, 'planPrints');
			const ids = Array.from({ length: n }, (_, i) => w.builds[i % w.builds.length]);
			const views = await Promise.all(ids.map((id) => view(id)));
			expect(spy).toHaveBeenCalledTimes(1);
			const live = await livePlannedPrinters(w.db, 'org1');
			expect(spy).toHaveBeenCalledTimes(1); // and that answer was cached
			views.forEach((v, i) => {
				const mine = live.get(ids[i])!;
				const planned = livePrinter(v) as { number: number; plannedPrinterId: string }[];
				expect(planned.length).toBeGreaterThan(0);
				for (const p of planned) expect(mine.get(p.number)).toBe(p.plannedPrinterId);
				expect(planned).toHaveLength(mine.size);
			});
		}
	);

	it('two workspaces computing at the same time each get their own plan, and never the other one', async () => {
		const spy = vi.spyOn(planner, 'planPrints');
		const mixed = [
			...w.builds.map((id) => ({ id, as: 'owner' })),
			...w.otherBuilds.map((id) => ({ id, as: 'solo' }))
		];
		const views = await Promise.all(mixed.map((m) => view(m.id, m.as)));
		expect(spy).toHaveBeenCalledTimes(2);
		views.forEach((v, i) => {
			const mine = w.builds.includes(mixed[i].id) ? ['p1', 'p2'] : ['q1', 'q2'];
			const planned = livePrinter(v) as { plannedPrinterId: string }[];
			expect(planned.length).toBeGreaterThan(0);
			for (const p of planned) expect(mine).toContain(p.plannedPrinterId);
		});
		const a = await livePlannedPrinters(w.db, 'org1');
		const b = await livePlannedPrinters(w.db, 'org2');
		expect([...a.keys()].sort()).toEqual([...w.builds].sort());
		expect([...b.keys()].sort()).toEqual([...w.otherBuilds].sort());
	});

	it('a clear while a plan is being computed keeps that (stale) answer out of the cache', async () => {
		const spy = vi.spyOn(planner, 'planPrints');
		const running = livePlannedPrinters(w.db, 'org1');
		clearPlanUnitsCache('org1'); // a mutation committed while it was computing
		await running;
		expect(spy).toHaveBeenCalledTimes(1);
		await livePlannedPrinters(w.db, 'org1');
		expect(spy).toHaveBeenCalledTimes(2); // not served from the stale computation
		await livePlannedPrinters(w.db, 'org1');
		expect(spy).toHaveBeenCalledTimes(2); // the fresh one is cached
	});

	it("clearing one workspace leaves another's cached plan alone", async () => {
		const spy = vi.spyOn(planner, 'planPrints');
		await livePlannedPrinters(w.db, 'org1');
		await livePlannedPrinters(w.db, 'org2');
		expect(spy).toHaveBeenCalledTimes(2);
		clearPlanUnitsCache('org1');
		await livePlannedPrinters(w.db, 'org2');
		expect(spy).toHaveBeenCalledTimes(2);
		await livePlannedPrinters(w.db, 'org1');
		expect(spy).toHaveBeenCalledTimes(3);
	});

	it('a second request is not affected by one that is computing (no module-level flag)', async () => {
		// the first view starts the computation; the second, started right after, still gets the live plan
		const [a, b] = w.builds;
		const [va, vb] = await Promise.all([view(a), view(b)]);
		expect(livePrinter(va).length).toBeGreaterThan(0);
		expect(livePrinter(vb).length).toBeGreaterThan(0);
	});
});
