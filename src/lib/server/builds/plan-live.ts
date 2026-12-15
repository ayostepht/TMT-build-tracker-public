/**
 * Print planner: the LIVE plan on the server. A plate's planned printer is not saved any more (no "Accept
 * plan"): it follows the plan, which `planPrints` makes from the workspace's builds, printers (hours,
 * preferences, what is printing now) and filament, exactly as the client's live Plan view does. Only a pin
 * (`build_plate_plans.pinned`, a plain pin or a manual move) is stored, and a pin wins.
 *
 * `livePlannedPrinters` is the plate -> printer map of that plan, cached per workspace like the plan units
 * (5 s, cleared by `clearPlanUnitsCache` after every mutation of the workspace) and read by `attachPlan`, so
 * every reader of `Plate.plannedPrinterId` (the chip, the printer filter, Next up, job matching) follows the
 * live plan.
 *
 * Concurrency (hosted runs many requests at once, unlike the synchronous self-hosted code):
 * - There is no module-level "busy" flag. The computation loads every build's view with the PINNED loader
 *   (`loadBuildViewPinned`, no live plan), so it cannot recurse by construction and no request is affected
 *   by another one.
 * - Concurrent misses for one workspace share one computation (`inflight`). A clear drops the in-flight
 *   entry, and a computation stores its answer only while it is still the registered one, so a plan that
 *   started before a mutation is never cached.
 * - It runs on the connection POOL, for read paths only: `loadBuildView` needs a `Db`, a transaction does not
 *   type-check there. A mutation therefore never waits on the pool for a second connection.
 *
 * The client keeps planning live for the Plan screen with its fresher printer progress, so for a moment (up
 * to the cache time, or a printer event the server has not seen) the two can disagree on a plate that is
 * not pinned; the Plan screen is always right about itself.
 */
import { combineStock } from '#lib/domain/plan-input.ts';
import { planPrints, plannedRanks } from '#lib/domain/planner.ts';
import type { Db } from '../db';
import { getMemberActor } from '../printers/system';
import { listPublic } from '../printers/store';
import { TtlMemo, PLAN_UNITS_TTL_MS, MAX_MEMO_ENTRIES, collectPlan } from './plan-units';

/** buildId -> plate number -> printer id. */
export type LivePlanned = Map<string, Map<number, string>>;
/** buildId -> plate number -> position among its printer's rows (0 = next): what "Next up" reads. */
export type LiveRanks = Map<string, Map<number, number>>;
/** The live plan's answer: each plate's printer and its place in that printer's queue. */
export interface LiveResult {
	printers: LivePlanned;
	ranks: LiveRanks;
}

/** Created on first use: plan-units.ts and this file import each other. */
let cache: TtlMemo<LiveResult> | null = null;
const memo = () => (cache ??= new TtlMemo<LiveResult>(PLAN_UNITS_TTL_MS, MAX_MEMO_ENTRIES));
/** Misses being computed right now, so concurrent requests for one workspace share one computation. */
const inflight = new Map<string, Promise<LiveResult>>();

/** Keys start with the workspace id (`TtlMemo` groups by it): one workspace's answer never reaches another. */
const keyOf = (orgId: string) => `${orgId}\u0001live`;

/** Forget the workspace's live plan (all workspaces without an id), cached or still being computed. */
export function clearLivePlan(orgId?: string): void {
	cache?.clear(orgId ? `${orgId}\u0001` : undefined);
	for (const k of [...inflight.keys()])
		if (!orgId || k.startsWith(`${orgId}\u0001`)) inflight.delete(k);
}

/** Test hook: computations running right now. */
export const livePlanInflight = (): number => inflight.size;

/** The plan's answer, or empty when there is nothing to plan or the computation failed. Never throws. */
async function compute(db: Db, orgId: string, now: number): Promise<LiveResult> {
	const out: LivePlanned = new Map();
	const ranks: LiveRanks = new Map();
	try {
		const actor = await getMemberActor(db, orgId);
		if (actor && (await listPublic(db, orgId)).some((p) => p.enabled)) {
			const minute = Math.floor(now / 60_000) * 60_000;
			const c = await collectPlan(db, orgId, actor, null, minute);
			if (c.units.length) {
				const { stock, holds } = combineStock(c.stock, minute, 'UTC');
				const plan = planPrints(c.units, c.printers, { now: minute, stock, holds });
				for (const r of plannedRanks(plan)) {
					if (!r.buildId) continue;
					let m = out.get(r.buildId);
					if (!m) out.set(r.buildId, (m = new Map()));
					m.set(r.plate, r.printerId);
					let k = ranks.get(r.buildId);
					if (!k) ranks.set(r.buildId, (k = new Map()));
					k.set(r.plate, r.rank);
				}
			}
		}
	} catch {
		// A failing plan must not take every build view down: pins only until the answer expires (the
		// same time a good answer lives). No id and no message: the error may carry either.
		out.clear();
		ranks.clear();
		console.error('[tmt] live plan failed; showing pinned plates only');
	}
	return { printers: out, ranks };
}

/**
 * The live plan for every active build of the workspace: which printer each plate is on and its place in that
 * printer's queue. Empty without printers. `db` is the pool (never a transaction).
 */
export function livePlan(db: Db, orgId: string, now: number = Date.now()): Promise<LiveResult> {
	const key = keyOf(orgId);
	const hit = memo().get(key, now);
	if (hit) return Promise.resolve(hit);
	const pending = inflight.get(key);
	if (pending) return pending;
	const p: Promise<LiveResult> = compute(db, orgId, now).then((out) => {
		// Still the registered computation? A clear (a mutation) in the meantime means it is stale.
		if (inflight.get(key) === p) {
			inflight.delete(key);
			memo().set(key, out, now);
		}
		return out;
	});
	inflight.set(key, p);
	return p;
}

/** Which printer the live plan puts each plate on. */
export async function livePlannedPrinters(
	db: Db,
	orgId: string,
	now: number = Date.now()
): Promise<LivePlanned> {
	return (await livePlan(db, orgId, now)).printers;
}

/** Where the live plan puts each plate in its printer's queue (0 = next). */
export async function livePlannedRanks(
	db: Db,
	orgId: string,
	now: number = Date.now()
): Promise<LiveRanks> {
	return (await livePlan(db, orgId, now)).ranks;
}
