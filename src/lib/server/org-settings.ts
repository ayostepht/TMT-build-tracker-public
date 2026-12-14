import { isDeepStrictEqual } from 'node:util';
import { and, eq } from 'drizzle-orm';
import {
	MAX_OVERRIDES,
	overrideCutoff,
	validateSchedule,
	validateOverrideWindows,
	validDate,
	validZone,
	type OverrideWindow,
	type PrinterSchedule
} from '#lib/domain/schedule-windows.ts';
import type { PrinterPrefs } from '#lib/domain/printer-prefs.ts';
import { advisoryLock, first, type Db, type DbOrTx } from './db';
import { organizationSettings, printers } from './db/schema';

export interface OrgSettings {
	/** Log finished prints automatically (needs a plate link and slicer grams). */
	autoLogPrints: boolean;
}

type Extra = { autoLogPrints?: boolean };

export async function getOrgSettings(db: DbOrTx, orgId: string): Promise<OrgSettings> {
	const r = await first(
		db.select().from(organizationSettings).where(eq(organizationSettings.organizationId, orgId))
	);
	const extra = (r?.settings ?? {}) as Extra;
	return { autoLogPrints: extra.autoLogPrints === true };
}

/**
 * Read-modify-write of the settings blob. Serialised per workspace with an advisory lock so two
 * concurrent writers (an expected-plate edit and a job attaching) cannot lose each other's change.
 */
async function upsert(
	db: Db,
	orgId: string,
	mutate: (cur: Record<string, unknown>) => Partial<typeof organizationSettings.$inferInsert>
): Promise<void> {
	await db.transaction(async (tx) => {
		await advisoryLock(tx, 'org-settings:' + orgId);
		const cur = await first(
			tx.select().from(organizationSettings).where(eq(organizationSettings.organizationId, orgId))
		);
		const settings = { ...((cur?.settings ?? {}) as Record<string, unknown>) };
		const set = mutate(settings);
		const row = { settings, updatedAt: new Date(), ...set };
		if (cur)
			await tx
				.update(organizationSettings)
				.set(row)
				.where(eq(organizationSettings.organizationId, orgId));
		else await tx.insert(organizationSettings).values({ organizationId: orgId, ...row });
	});
}

/**
 * Like `upsert`, but `mutate` also returns a result for the caller and says whether to write
 * (`write: false` = nothing changed). The read, the decision and the write sit under one lock.
 */
async function upsertResult<R>(
	db: Db,
	orgId: string,
	mutate: (
		cur: Record<string, unknown>,
		tx: DbOrTx
	) => { write: boolean; result: R } | Promise<{ write: boolean; result: R }>
): Promise<R> {
	return db.transaction(async (tx) => {
		await advisoryLock(tx, 'org-settings:' + orgId);
		const cur = await first(
			tx.select().from(organizationSettings).where(eq(organizationSettings.organizationId, orgId))
		);
		const settings = { ...((cur?.settings ?? {}) as Record<string, unknown>) };
		const { write, result } = await mutate(settings, tx);
		if (!write) return result;
		const row = { settings, updatedAt: new Date() };
		if (cur)
			await tx
				.update(organizationSettings)
				.set(row)
				.where(eq(organizationSettings.organizationId, orgId));
		else await tx.insert(organizationSettings).values({ organizationId: orgId, ...row });
		return result;
	});
}

export async function setOrgSettings(
	db: Db,
	orgId: string,
	patch: Partial<OrgSettings>
): Promise<void> {
	await upsert(db, orgId, (settings) => {
		if (patch.autoLogPrints !== undefined) settings.autoLogPrints = patch.autoLogPrints;
		return {};
	});
}

/** "Start on printer X": the plate the user said they are printing there. A suggestion the user confirms; cleared when a job attaches or ends. */
export interface ExpectedPlate {
	buildId: string;
	plate: number;
	/** The part(s) the next job covers (perPartRuns plates: one color per print). */
	partSlugs?: string[];
	/** Only these pieces (indexes into the part's `components`) of the single part in `partSlugs` are on the print. */
	comps?: number[];
	/** The unlinked job that was already running when it was sent, or the first job that started after. */
	jobId?: string;
	at: number;
}
export async function getExpected(
	db: DbOrTx,
	orgId: string,
	printerId: string
): Promise<ExpectedPlate | null> {
	const r = await first(
		db
			.select({ s: organizationSettings.settings })
			.from(organizationSettings)
			.where(eq(organizationSettings.organizationId, orgId))
	);
	const all = ((r?.s ?? {}) as { expected?: Record<string, ExpectedPlate> }).expected ?? {};
	return all[printerId] ?? null;
}
export async function setExpected(
	db: Db,
	orgId: string,
	printerId: string,
	e: ExpectedPlate | null
): Promise<void> {
	await upsert(db, orgId, (settings) => {
		const all = { ...((settings.expected as Record<string, ExpectedPlate>) ?? {}) };
		if (e) all[printerId] = e;
		else delete all[printerId];
		settings.expected = all;
		return {};
	});
}

/**
 * Print planner, Phase 3a: each printer's "when can someone be here?" schedule, stored in the settings
 * json as `planner.printers[printerId]`. Entries that no longer validate are ignored on read.
 */
type PlannerSettings = { printers?: Record<string, unknown>; buildOrder?: unknown };

function schedulesOf(settings: Record<string, unknown>): Record<string, PrinterSchedule> {
	const raw = (settings as { planner?: PlannerSettings }).planner?.printers;
	const out: Record<string, PrinterSchedule> = {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
	for (const [id, v] of Object.entries(raw)) {
		const c = validateSchedule(v);
		if (c.ok) out[id] = c.schedule;
	}
	return out;
}

export async function getPrinterSchedules(
	db: DbOrTx,
	orgId: string
): Promise<Record<string, PrinterSchedule>> {
	const r = await first(
		db
			.select({ s: organizationSettings.settings })
			.from(organizationSettings)
			.where(eq(organizationSettings.organizationId, orgId))
	);
	const all = schedulesOf((r?.s ?? {}) as Record<string, unknown>);
	if (!Object.keys(all).length) return all;
	// An entry whose printer is gone (or never was this workspace's) is not returned: a schedule write
	// that raced a printer delete cannot bring back a ghost.
	const own = new Set(
		(
			await db.select({ id: printers.id }).from(printers).where(eq(printers.organizationId, orgId))
		).map((p) => p.id)
	);
	return Object.fromEntries(Object.entries(all).filter(([id]) => own.has(id)));
}

function putSchedule(
	settings: Record<string, unknown>,
	printerId: string,
	schedule: PrinterSchedule | null
): void {
	const planner = { ...((settings.planner as PlannerSettings | undefined) ?? {}) };
	const all = { ...(planner.printers ?? {}) };
	if (schedule) all[printerId] = schedule;
	else delete all[printerId];
	planner.printers = all;
	settings.planner = planner;
}

/**
 * Set (a validated schedule) or clear (null) one printer's schedule. The caller checks the printer
 * belongs to the workspace and validates; clearing never needs the printer (that is how a deleted
 * printer's entry is pruned).
 */
export async function setPrinterSchedule(
	db: Db,
	orgId: string,
	printerId: string,
	schedule: PrinterSchedule | null
): Promise<void> {
	await upsert(db, orgId, (settings) => {
		putSchedule(settings, printerId, schedule);
		return {};
	});
}

/**
 * The route's save: like `setPrinterSchedule`, but the read-modify-write sits under the per-workspace
 * lock. With `keepOverrides` the date overrides already saved replace `schedule.overrides` (a save from
 * the weekly-windows sheet must not drop them, and a concurrent override edit must not be lost). With
 * `keepPrefer` the saved printer preferences are kept the same way, even when the save clears the
 * schedule (the entry then holds only the preferences). A set (not a clear) checks inside the lock that
 * the printer still belongs to the workspace and writes nothing when it does not (`printerGone`), so a
 * save racing a printer delete cannot re-create the entry.
 */
export async function savePrinterSchedule(
	db: Db,
	orgId: string,
	printerId: string,
	schedule: PrinterSchedule | null,
	opts: { keepOverrides?: boolean; keepPrefer?: boolean } = {}
): Promise<{ schedule: PrinterSchedule | null; printerGone: boolean }> {
	type Saved = { schedule: PrinterSchedule | null; printerGone: boolean };
	return upsertResult<Saved>(db, orgId, async (settings, tx) => {
		const saved =
			opts.keepOverrides || opts.keepPrefer ? schedulesOf(settings)[printerId] : undefined;
		let next = schedule;
		if (next) {
			const row = await first(
				tx
					.select({ id: printers.id })
					.from(printers)
					.where(and(eq(printers.id, printerId), eq(printers.organizationId, orgId)))
			);
			if (!row) return { write: false, result: { schedule: null, printerGone: true } };
			if (opts.keepOverrides && saved?.overrides?.length)
				next = { ...next, overrides: saved.overrides };
		}
		// Printer preferences belong to the printer, not to its hours: a save that does not name them keeps
		// them, even when it clears the schedule (the entry then holds only the preferences).
		if (opts.keepPrefer && saved?.prefer)
			next = next
				? { ...next, prefer: saved.prefer }
				: { tz: saved.tz, windows: [], prefer: saved.prefer };
		putSchedule(settings, printerId, next);
		return { write: true, result: { schedule: next, printerGone: false } };
	});
}

export type SavePrefsResult =
	| { ok: true; schedule: PrinterSchedule | null; prefer: PrinterPrefs | null }
	| { ok: false; notFound?: true; error: string };

/**
 * Set (validated preferences) or clear (null) one printer's soft preferences, inside one settings write, without
 * touching its windows, overrides, slots, TPU or changeover. A printer with no schedule gets an entry with no
 * windows (always attended) in `opts.tz` (a valid IANA zone, needed only then); an entry left with nothing in
 * it after a clear is removed. The printer must belong to the workspace (checked inside the lock).
 */
export async function savePrinterPrefs(
	db: Db,
	orgId: string,
	printerId: string,
	prefs: PrinterPrefs | null,
	opts: { tz?: unknown; now?: number } = {}
): Promise<SavePrefsResult> {
	return upsertResult<SavePrefsResult>(db, orgId, async (settings, tx) => {
		const fail = (error: string, notFound?: true) => ({
			write: false,
			result: { ok: false, error, ...(notFound ? { notFound } : {}) } as SavePrefsResult
		});
		const row = await first(
			tx
				.select({ id: printers.id })
				.from(printers)
				.where(and(eq(printers.id, printerId), eq(printers.organizationId, orgId)))
		);
		if (!row) return fail('Not found', true);
		const cur = schedulesOf(settings)[printerId] ?? null;
		if (!cur && !prefs) return { write: false, result: { ok: true, schedule: null, prefer: null } };
		let tz: string;
		if (cur) tz = cur.tz;
		else if (validZone(opts.tz)) tz = opts.tz;
		else return fail('This printer has no schedule yet: send its time zone (tz).');
		const { prefer: _old, ...rest } = cur ?? { tz, windows: [] };
		void _old;
		const c = validateSchedule(prefs ? { ...rest, prefer: prefs } : rest, opts.now);
		if (!c.ok) return fail(c.error);
		const s = c.schedule;
		const empty =
			!s.windows.length &&
			!s.overrides?.length &&
			s.slots == null &&
			s.tpu == null &&
			s.changeoverMin == null &&
			!s.prefer;
		putSchedule(settings, printerId, empty ? null : s);
		return {
			write: true,
			result: { ok: true, schedule: empty ? null : s, prefer: s.prefer ?? null }
		};
	});
}

export type OverrideResult =
	{ ok: true; schedule: PrinterSchedule | null; changed: boolean } | { ok: false; error: string };

/**
 * Set (`windows` = a list; [] = away all day) or remove (`windows` = null) the override for one calendar
 * date on one printer's schedule, without touching the rest. The caller checks the printer belongs to the
 * workspace. A printer with no schedule gets one (no weekly windows, so always attended except on override
 * dates) from `opts.tz`; without `opts.tz` that is an error for a set and a no-op for a remove.
 * A date more than OVERRIDE_KEEP_DAYS in the past is refused (writes would prune it anyway).
 * The read, the check and the write run under the per-workspace lock, so concurrent override edits
 * do not lose each other.
 */
export async function setScheduleOverride(
	db: Db,
	orgId: string,
	printerId: string,
	date: unknown,
	windows: unknown,
	opts: { tz?: unknown; now?: number } = {}
): Promise<OverrideResult> {
	const now = opts.now ?? Date.now();
	if (!validDate(date)) return { ok: false, error: 'date must be YYYY-MM-DD.' };
	let wins: OverrideWindow[] | null = null;
	if (windows !== null) {
		const w = validateOverrideWindows(windows);
		if (!w.ok) return { ok: false, error: w.error };
		wins = w.windows;
	}
	return upsertResult<OverrideResult>(
		db,
		orgId,
		(settings): { write: boolean; result: OverrideResult } => {
			const fail = (error: string) => ({
				write: false,
				result: { ok: false, error } as OverrideResult
			});
			const cur = schedulesOf(settings)[printerId] ?? null;
			if (!cur && wins === null)
				return { write: false, result: { ok: true, schedule: null, changed: false } };
			let tz: string;
			if (cur) tz = cur.tz;
			else if (validZone(opts.tz)) tz = opts.tz;
			else return fail('This printer has no schedule yet: send its time zone (tz).');
			if (wins && date < overrideCutoff(tz, now)) return fail('That date is too far in the past.');
			const others = (cur?.overrides ?? []).filter((o) => o.date !== date);
			if (wins && others.length + 1 > MAX_OVERRIDES)
				return fail(`At most ${MAX_OVERRIDES} date overrides.`);
			const next = validateSchedule(
				{
					...(cur ?? { tz, windows: [] }),
					overrides: wins ? [...others, { date, windows: wins }] : others
				},
				now
			);
			if (!next.ok) return fail(next.error);
			// Both sides come out of validateSchedule with the same key order; compare structurally anyway.
			const same = isDeepStrictEqual(cur, next.schedule);
			if (!same) putSchedule(settings, printerId, next.schedule);
			return { write: !same, result: { ok: true, schedule: next.schedule, changed: !same } };
		}
	);
}

/** Most build ids the saved plan order keeps. */
export const MAX_BUILD_ORDER = 200;

/**
 * Print planner, one shared plan per workspace: the builds' priority order, first = gets the printers
 * first, stored as `planner.buildOrder` (build ids). Builds not listed follow in the default order.
 */
export async function getPlannerBuildOrder(db: DbOrTx, orgId: string): Promise<string[]> {
	const r = await first(
		db
			.select({ s: organizationSettings.settings })
			.from(organizationSettings)
			.where(eq(organizationSettings.organizationId, orgId))
	);
	const raw = ((r?.s ?? {}) as { planner?: PlannerSettings }).planner?.buildOrder;
	return Array.isArray(raw)
		? [...new Set(raw.filter((x): x is string => typeof x === 'string'))].slice(0, MAX_BUILD_ORDER)
		: [];
}

/** Replace the saved build order (the caller validates the ids); keeps `planner.printers`. */
export async function setPlannerBuildOrder(db: Db, orgId: string, ids: string[]): Promise<void> {
	await upsert(db, orgId, (settings) => {
		const planner = { ...((settings.planner as PlannerSettings | undefined) ?? {}) };
		planner.buildOrder = [...new Set(ids)].slice(0, MAX_BUILD_ORDER);
		settings.planner = planner;
		return {};
	});
}

/**
 * Save a new build order computed from the saved one: `compute` gets the saved order and the locked
 * transaction (so it can read the workspace's builds in the same step) and returns the ids to store.
 * The read, the merge and the write run under the per-workspace lock, so two saves, or a save and
 * any other settings write, cannot lose each other. Returns what was stored.
 */
export async function updatePlannerBuildOrder(
	db: Db,
	orgId: string,
	compute: (saved: string[], tx: DbOrTx) => Promise<string[]>
): Promise<string[]> {
	return upsertResult<string[]>(db, orgId, async (settings, tx) => {
		const planner = { ...((settings.planner as PlannerSettings | undefined) ?? {}) };
		const raw = planner.buildOrder;
		const saved = Array.isArray(raw)
			? [...new Set(raw.filter((x): x is string => typeof x === 'string'))].slice(
					0,
					MAX_BUILD_ORDER
				)
			: [];
		const order = [...new Set(await compute(saved, tx))].slice(0, MAX_BUILD_ORDER);
		planner.buildOrder = order;
		settings.planner = planner;
		return { write: true, result: order };
	});
}
