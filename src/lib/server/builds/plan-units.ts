import { and, eq, inArray, sql } from 'drizzle-orm';
import { inputPrinters } from '#lib/components/plan-view.ts';
import { planInputs, stockEntries, type PlanJob, type StockEntry } from '#lib/domain/plan-input.ts';
import type { PlanUnit, PlannerPrinter } from '#lib/domain/planner.ts';
import type { BuildView } from '#lib/domain/types.ts';
import { first, type DbOrTx } from '../db';
import { buildParts, builds, printRuns, printerJobs } from '../db/schema';
import { getPlannerBuildOrder } from '../org-settings';
import { listPublic } from '../printers/store';
import { buildRows, type BuildRow } from './list';
import { clearLivePlan } from './plan-live';
import { loadBuildViewPinned } from './view';

/**
 * One shared plan per workspace: what the plan of one build needs to know about the workspace's OTHER
 * active builds. The units are made here, with `planInputs` on each build's own view (one code path, no
 * printer-specific seconds on the client), and tagged with `buildId`, `buildName` and `priority` (0 = the
 * build that gets the printers first, counting the build being looked at).
 *
 * Filament: each unit carries the grams it needs by stock key (`UnitFilament`), and `stock` lists the
 * included builds' filament slots that those units use. The client combines them with its own build's
 * (`combineStock`): a stock key is shared between builds only when both slots are linked to the same
 * Spoolman filament; otherwise each build counts its own spools. "Not on hand" is read per slot, and a
 * hold on a shared Spoolman filament holds every build that uses it. The server cannot turn a 'back on'
 * date into a time (that is local midnight in the viewer's zone), so the entries keep the date.
 *
 * Caps, so one request stays small: at most MAX_PLAN_BUILDS other builds and MAX_PLAN_UNITS units in all,
 * and at most MAX_PLAN_SCAN builds are even looked at. Past a cap the LATER builds (lowest priority) are
 * left out whole, never part of one, and `truncated` says so: the plan then only knows the first builds
 * and prints of the others are not held back for.
 */
export const MAX_PLAN_BUILDS = 10;
export const MAX_PLAN_UNITS = 2000;
export const MAX_PLAN_SCAN = 25;
/** Builds whose views (and job rows) `collectPlan` loads at the same time on the pool. */
export const PLAN_LOAD_GROUP = 4;

export interface PlanOrderEntry {
	id: string;
	name: string;
	/** The build the request is for. */
	self: boolean;
}

export interface WorkspacePlanUnits {
	units: PlanUnit[];
	/** The build the request is for: where it stands in the order (0 = first). */
	selfPriority: number;
	/** The builds in the plan, in priority order, the caller's build included. */
	order: PlanOrderEntry[];
	truncated: boolean;
	/** Filament slots of the included builds that their units use. */
	stock: StockEntry[];
}

/** When each build first printed anything (ms): its first run, linked job or started part. */
async function firstStarted(db: DbOrTx, ids: string[]): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	if (!ids.length) return out;
	const note = (id: string | null, at: Date | null) => {
		const n = at instanceof Date ? at.getTime() : NaN;
		if (id && Number.isFinite(n) && n > 0) out.set(id, Math.min(out.get(id) ?? Infinity, n));
	};
	for (const r of await db
		.select({
			id: printRuns.buildId,
			at: sql<Date | null>`min(${printRuns.createdAt})`.mapWith(printRuns.createdAt)
		})
		.from(printRuns)
		.where(inArray(printRuns.buildId, ids))
		.groupBy(printRuns.buildId))
		note(r.id, r.at);
	for (const r of await db
		.select({
			id: printerJobs.buildId,
			at: sql<Date | null>`min(${printerJobs.startedAt})`.mapWith(printerJobs.startedAt)
		})
		.from(printerJobs)
		.where(inArray(printerJobs.buildId, ids))
		.groupBy(printerJobs.buildId))
		note(r.id, r.at);
	for (const r of await db
		.select({
			id: buildParts.buildId,
			at: sql<Date | null>`min(${buildParts.startedAt})`.mapWith(buildParts.startedAt)
		})
		.from(buildParts)
		.where(inArray(buildParts.buildId, ids))
		.groupBy(buildParts.buildId))
		note(r.id, r.at);
	return out;
}

/**
 * Builds in priority order: the saved `planner.buildOrder` first, then the rest by the time their first
 * print started (builds that have not started follow), then by creation time, then id.
 */
export async function orderBuilds(
	db: DbOrTx,
	orgId: string,
	rows: readonly BuildRow[]
): Promise<BuildRow[]> {
	const saved = await getPlannerBuildOrder(db, orgId);
	const rank = new Map(saved.map((id, i) => [id, i]));
	const started = await firstStarted(
		db,
		rows.map((r) => r.id)
	);
	return [...rows].sort((a, b) => {
		const ra = rank.get(a.id);
		const rb = rank.get(b.id);
		if (ra != null || rb != null) {
			if (ra == null) return 1;
			if (rb == null) return -1;
			return ra - rb;
		}
		return (
			(started.get(a.id) ?? Infinity) - (started.get(b.id) ?? Infinity) ||
			a.created - b.created ||
			(a.id < b.id ? -1 : 1)
		);
	});
}

interface LoadedBuild {
	view: BuildView | null;
	jobRows: { printerId: string; plate: number | null; slugs: string[] | null }[];
}

/** One build's pinned view and its live job rows (what `collectPlan` needs of it). */
async function loadOne(db: DbOrTx, buildId: string, userId: string): Promise<LoadedBuild> {
	const [view, jobRows] = await Promise.all([
		loadBuildViewPinned(db, buildId, userId),
		db
			.select({
				printerId: printerJobs.printerId,
				plate: printerJobs.plateNumber,
				slugs: printerJobs.partSlugs
			})
			.from(printerJobs)
			.where(
				and(eq(printerJobs.buildId, buildId), inArray(printerJobs.status, ['printing', 'paused']))
			)
	]);
	return { view, jobRows };
}

/** Plan units of the workspace's other active builds. `excludeId` is the build whose plan this is. */
export async function workspacePlanUnits(
	db: DbOrTx,
	orgId: string,
	userId: string,
	excludeId: string | null,
	now: number
): Promise<WorkspacePlanUnits> {
	const { printers: _p, ...out } = await collectPlan(db, orgId, userId, excludeId, now);
	void _p;
	return out;
}

/**
 * `workspacePlanUnits` plus the planner's printers (busy until, schedule, preferences), for the live plan.
 * Every build's view is loaded PINNED (`loadBuildViewPinned`): the units only depend on pins, and the live
 * plan, which calls this, must never ask for itself.
 */
export async function collectPlan(
	db: DbOrTx,
	orgId: string,
	userId: string,
	excludeId: string | null,
	now: number,
	opts: { group?: number } = {}
): Promise<WorkspacePlanUnits & { printers: PlannerPrinter[] }> {
	// Active: not a draft (buildRows leaves drafts out), not finished. The caller's own build always counts.
	const rows = (await buildRows(db, [orgId])).filter((r) => !r.finished || r.id === excludeId);
	const printers = await listPublic(db, orgId);
	const planPrinters = inputPrinters(printers, now);
	const sec = new Map(printers.map((p) => [p.id, p.status?.remainingSec]));

	const units: PlanUnit[] = [];
	const lanePrinters = new Map<string, PlannerPrinter>();
	const order: PlanOrderEntry[] = [];
	const stock: StockEntry[] = [];
	let selfPriority: number | null = null;
	let truncated = false;
	let scanned = 0;
	let others = 0;

	const ordered = await orderBuilds(db, orgId, rows);
	// Loading is the slow part (a view is ~26 statements). On the pool, the views of a few builds are loaded
	// at the same time, in order and in groups; the caps below are still decided one build at a time, in order,
	// so the answer is the same as with one at a time. Never more than MAX_PLAN_SCAN builds are loaded. In a
	// transaction (one connection) it stays sequential.
	const group = opts.group ?? ('$client' in db ? PLAN_LOAD_GROUP : 1);
	const toLoad = ordered.filter((r) => r.id !== excludeId).slice(0, MAX_PLAN_SCAN);
	const loaded = new Map<string, Promise<LoadedBuild>>();
	const loadFrom = (id: string): Promise<LoadedBuild> => {
		const at = toLoad.findIndex((r) => r.id === id);
		for (const r of toLoad.slice(at, at + group))
			if (!loaded.has(r.id)) {
				const p = loadOne(db, r.id, userId);
				p.catch(() => {}); // a failure surfaces where it is awaited, in order
				loaded.set(r.id, p);
			}
		return loaded.get(id)!;
	};

	for (const row of ordered) {
		if (row.id === excludeId) {
			selfPriority = order.length;
			order.push({ id: row.id, name: row.name, self: true });
			continue;
		}
		if (others >= MAX_PLAN_BUILDS || scanned >= MAX_PLAN_SCAN) {
			truncated = true;
			break;
		}
		scanned++;
		const { view, jobRows } = await loadFrom(row.id);
		if (!view) continue;
		const jobs: PlanJob[] = jobRows.map((j) => {
			const rem = sec.get(j.printerId);
			return {
				printerId: j.printerId,
				plate: j.plate,
				slugs: j.slugs ?? undefined,
				remainingSec: typeof rem === 'number' && Number.isFinite(rem) ? rem : null
			};
		});
		const made = planInputs(view, planPrinters, { now, jobs });
		const mine = made.units;
		for (const p of made.printers) {
			const cur = lanePrinters.get(p.id);
			if (!cur) lanePrinters.set(p.id, { ...p });
			else if (p.busyUntil != null) cur.busyUntil = Math.max(cur.busyUntil ?? 0, p.busyUntil);
		}
		if (!mine.length) continue; // nothing left to print: not part of the plan
		if (units.length + mine.length > MAX_PLAN_UNITS) {
			truncated = true;
			break;
		}
		const priority = order.length;
		order.push({ id: row.id, name: view.build.name, self: false });
		others++;
		for (const u of mine)
			units.push({ ...u, buildId: row.id, buildName: view.build.name, priority });
		const used = new Set(mine.flatMap((u) => (u.filaments ?? []).map((f) => f.role)));
		stock.push(...stockEntries(view).filter((e) => used.has(e.role)));
	}
	// The caller's build was not reached (a cap cut the list short): it follows every build included.
	if (selfPriority == null && excludeId) {
		selfPriority = order.length;
		const self = rows.find((r) => r.id === excludeId);
		if (self) order.push({ id: self.id, name: self.name, self: true });
	}
	return {
		units,
		selfPriority: selfPriority ?? order.length,
		order,
		truncated,
		stock,
		printers: [...lanePrinters.values()]
	};
}

/**
 * A short memo of `workspacePlanUnits` per workspace and excluded build. The memo is per process:
 * the hosted site runs one instance (see CLAUDE.md, Stack), so no cross-instance invalidation is needed;
 * a second instance would simply keep its own copy for at most the TTL. Keys start with the workspace
 * id, so one workspace's answer is never served to another. One answer costs a parts query per
 * build plus up to 25 view loads and `planInputs` runs, and every open Plan view asks again on each printer
 * event, so answers are reused for PLAN_UNITS_TTL_MS. There is no hook from build mutations: a change to
 * another build shows up within the TTL (the client also refetches every few minutes). Saving the order
 * clears the workspace's entries at once. Access is checked by the route before it gets here, and every
 * member sees the same answer.
 */
export const PLAN_UNITS_TTL_MS = 5000;
export const MAX_MEMO_ENTRIES = 200;
/**
 * Most entries one workspace holds: its builds each add a key (plus the no-exclude one), so a workspace
 * with many builds could otherwise push every other workspace out. 30 covers a large workspace's builds
 * while leaving room for several others under the global cap.
 */
export const MAX_MEMO_PER_WORKSPACE = 30;

function groupOf(key: string): string {
	const i = key.indexOf('\u0001');
	return i < 0 ? key : key.slice(0, i);
}

/**
 * A small insertion-ordered TTL memo. When full it drops entries past their TTL, then the OLDEST
 * entries one by one: never everything, so one workspace's traffic cannot empty another's answers.
 * Keys are `<group>\u0001<rest>` (the group is the workspace id); with a `perGroup` limit, a group over
 * its limit first drops its own oldest entries. The in-flight map below is separate and not capped here.
 */
export class TtlMemo<V> {
	private map = new Map<string, { at: number; value: V }>();
	constructor(
		private ttl: number,
		private max: number,
		private perGroup = Infinity
	) {}
	get size(): number {
		return this.map.size;
	}
	keys(): string[] {
		return [...this.map.keys()];
	}
	get(key: string, now: number): V | undefined {
		const hit = this.map.get(key);
		return hit && now - hit.at >= 0 && now - hit.at < this.ttl ? hit.value : undefined;
	}
	set(key: string, value: V, now: number): void {
		this.map.delete(key); // a refreshed key moves to the newest end
		const group = groupOf(key);
		const mine: string[] = [];
		for (const [k, v] of this.map) {
			if (now - v.at >= this.ttl || now < v.at) this.map.delete(k);
			else if (groupOf(k) === group) mine.push(k);
		}
		// Oldest first (insertion order): make room for the new entry inside the group's limit.
		for (const k of mine) {
			if (mine.length < this.perGroup) break;
			this.map.delete(k);
			mine.shift();
		}
		if (this.map.size >= this.max) {
			for (const [k, v] of this.map) if (now - v.at >= this.ttl || now < v.at) this.map.delete(k);
			// Map iterates oldest first.
			for (const k of this.map.keys()) {
				if (this.map.size < this.max) break;
				this.map.delete(k);
			}
		}
		this.map.set(key, { at: now, value });
	}
	clear(prefix?: string): void {
		for (const k of [...this.map.keys()]) if (!prefix || k.startsWith(prefix)) this.map.delete(k);
	}
}

const memo = new TtlMemo<WorkspacePlanUnits>(
	PLAN_UNITS_TTL_MS,
	MAX_MEMO_ENTRIES,
	MAX_MEMO_PER_WORKSPACE
);
/** Misses being computed right now, so concurrent requests for one key share one computation. */
const inflight = new Map<string, Promise<WorkspacePlanUnits>>();
/** Bumped by `clearPlanUnitsCache`: a computation that started before a clear is not stored. */
let generation = 0;

/** Test hook: how many entries the memo holds. */
export function planUnitsCacheSize(): number {
	return memo.size;
}

export function clearPlanUnitsCache(orgId?: string): void {
	generation++;
	memo.clear(orgId ? `${orgId}\u0001` : undefined);
	clearLivePlan(orgId);
	if (orgId) {
		for (const k of [...inflight.keys()]) if (k.startsWith(`${orgId}\u0001`)) inflight.delete(k);
	} else inflight.clear();
}

export async function workspacePlanUnitsCached(
	db: DbOrTx,
	orgId: string,
	userId: string,
	excludeId: string | null,
	now: number
): Promise<WorkspacePlanUnits> {
	// `exclude` is caller-controlled: only a build of this workspace may become part of the key, so the
	// key space is bounded by real builds. Anything else answers like no exclude (the same entry).
	if (excludeId != null) {
		const own = await first(
			db
				.select({ id: builds.id })
				.from(builds)
				.where(and(eq(builds.id, excludeId), eq(builds.organizationId, orgId)))
		);
		if (!own) excludeId = null;
	}
	const key = `${orgId}\u0001${excludeId ?? ''}`;
	const hit = memo.get(key, now);
	if (hit) return hit;
	const pending = inflight.get(key);
	if (pending) return pending;
	const gen = generation;
	const p = workspacePlanUnits(db, orgId, userId, excludeId, now)
		.then((value) => {
			if (gen === generation) memo.set(key, value, now);
			return value;
		})
		.finally(() => {
			if (inflight.get(key) === p) inflight.delete(key);
		});
	inflight.set(key, p);
	return p;
}
