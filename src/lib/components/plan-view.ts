/**
 * The Plan view's pure helpers (print planner Phase 3c): printers and jobs of the client store into
 * planner inputs, the "keep the order already shown" hysteresis (docs/dev/plans/print-planner.md 4.5),
 * the accept-plan assignments and the wording of times. No Svelte, DOM or network.
 */
import { fmt, fmtHM } from '#lib/domain/format.ts';
import { filamentLabel } from '#lib/domain/labels.ts';
import type { PlanInputPrinter, PlanJob } from '#lib/domain/plan-input.ts';
import {
	planPrints,
	type PlanOpts,
	type PlanResult,
	type PlanRow,
	type PlanUnit,
	type PlanWait,
	type PlannerPrinter,
	unitUid
} from '#lib/domain/planner.ts';
import { dayKeyIn, firstAttended } from '#lib/domain/schedule-windows.ts';
import type { BuildView, Plate } from '#lib/domain/types.ts';
import type { PrinterJobView, PrinterPublic } from '#lib/printers/status.ts';

/** Score differences below this keep the plan already shown. */
export const HYSTERESIS_MS = 5 * 60_000;
/** A printer that reports "printing" without a time left is held this long. */
const UNKNOWN_BUSY_MS = 30 * 60_000;
/** The desktop lanes show this many days. */
export const AXIS_DAYS = 7;

const printing = (p: PrinterPublic) =>
	p.status?.state === 'printing' || p.status?.state === 'paused';

/** Enabled workspace printers as the planner wants them (bed, slots and TPU from the catalog; the schedule wins). */
export function inputPrinters(printers: readonly PrinterPublic[], now: number): PlanInputPrinter[] {
	return printers
		.filter((p) => p.enabled)
		.map((p) => {
			const d = p.planner?.defaults;
			const rem = p.status?.remainingSec;
			return {
				id: p.id,
				name: p.name,
				catalogId: p.catalogId,
				schedule: p.planner?.schedule ?? null,
				bed: d?.bed ? { bedX: d.bed.x, bedY: d.bed.y } : null,
				slots: d?.slots ?? null,
				tpu: d?.tpuDefault ?? null,
				busyUntil: printing(p)
					? now + (typeof rem === 'number' && Number.isFinite(rem) ? rem * 1000 : UNKNOWN_BUSY_MS)
					: null
			};
		});
}

/** This build's running jobs, with the printer's time left. */
export function planJobs(
	jobs: readonly PrinterJobView[],
	printers: readonly PrinterPublic[],
	buildId: string
): PlanJob[] {
	return jobs
		.filter(
			(j) =>
				j.buildId === buildId &&
				j.plateNumber != null &&
				(j.status === 'printing' || j.status === 'paused')
		)
		.map((j) => {
			const rem = printers.find((p) => p.id === j.printerId)?.status?.remainingSec;
			return {
				printerId: j.printerId,
				plate: j.plateNumber,
				slugs: j.partSlugs ?? undefined,
				remainingSec: typeof rem === 'number' && Number.isFinite(rem) ? rem : null
			};
		});
}

/** `unitUid -> printerId` of a plan (keys repeat between builds). */
export function assignmentsOf(plan: PlanResult): Map<string, string> {
	const m = new Map<string, string>();
	for (const l of plan.lanes) for (const r of l.rows) m.set(unitUid(r), l.printerId);
	return m;
}

/** The lanes' printers and orders as one string: equal strings mean the same plan shape. */
const shape = (plan: PlanResult) =>
	plan.lanes.map((l) => `${l.printerId}=${l.rows.map(unitUid).join(',')}`).join('|');

/**
 * Plan, but keep what is already shown when a fresh plan is not clearly better. The fresh plan is
 * compared with the previous plan's printers and order re-timed for the new `now` (each unit pinned to
 * the printer it was on): when both place the same units and finish within 5 minutes of each other, the
 * re-timed previous plan wins. A component concern: `planPrints` itself stays a pure greedy.
 */
export function planStable(
	units: readonly PlanUnit[],
	printers: readonly PlannerPrinter[],
	opts: PlanOpts,
	prev: PlanResult | null,
	thresholdMs = HYSTERESIS_MS
): PlanResult {
	const fresh = planPrints(units, printers, opts);
	if (!prev || shape(prev) === shape(fresh)) return fresh;
	const before = assignmentsOf(prev);
	const pinned = units.map((u) =>
		u.pinned || !before.has(unitUid(u)) ? u : { ...u, pinned: before.get(unitUid(u)) }
	);
	const kept = planPrints(pinned, printers, opts);
	const same =
		kept.unplaced.length === fresh.unplaced.length &&
		kept.beyondHorizon.length === fresh.beyondHorizon.length &&
		kept.waiting.length === fresh.waiting.length &&
		Math.abs((kept.projectedFinish ?? opts.now) - (fresh.projectedFinish ?? opts.now)) <
			thresholdMs;
	return same && kept.complete === fresh.complete ? { ...kept } : fresh;
}

/**
 * The part of a (shared) plan that belongs to the build being looked at: only its rows, misses and
 * finish. `ownBusyEnd` is when this build's own live jobs end (a plan of one build already is its own).
 * Rows of other builds are `buildId`-tagged and never reach this build's Plan view, chips or accept.
 */
export function ownPlan(plan: PlanResult, ownBusyEnd: number | null): PlanResult {
	const mine = <T extends { buildId?: string }>(x: T) => !x.buildId;
	if (
		plan.lanes.every((l) => l.rows.every(mine)) &&
		plan.unplaced.every(mine) &&
		plan.beyondHorizon.every(mine) &&
		plan.waiting.every(mine)
	)
		return plan;
	const lanes = plan.lanes.map((l) => ({ ...l, rows: l.rows.filter(mine) }));
	const unplaced = plan.unplaced.filter(mine);
	const beyondHorizon = plan.beyondHorizon.filter(mine);
	const waiting = plan.waiting.filter(mine);
	let finish = ownBusyEnd;
	for (const l of lanes) for (const r of l.rows) finish = Math.max(finish ?? 0, r.end);
	return {
		lanes,
		unplaced,
		beyondHorizon,
		waiting,
		projectedFinish: finish,
		complete: !unplaced.length && !beyondHorizon.length
	};
}

export interface BusySpan {
	buildId: string;
	buildName: string;
	start: number;
	end: number;
}

/** Gaps shorter than this between one build's rows on a printer read as one span. */
const SPAN_JOIN_MS = 30 * 60_000;

/** The printer's time other builds hold in the plan, one span per run of their back-to-back prints. */
export function busySpans(rows: readonly PlanRow[]): BusySpan[] {
	const out: BusySpan[] = [];
	for (const r of [...rows].filter((x) => x.buildId).sort((a, b) => a.start - b.start)) {
		const last = out[out.length - 1];
		if (last && last.buildId === r.buildId && r.start - last.end <= SPAN_JOIN_MS)
			last.end = Math.max(last.end, r.end);
		else
			out.push({
				buildId: r.buildId!,
				buildName: r.buildName ?? 'another build',
				start: r.start,
				end: r.end
			});
	}
	return out;
}

/** "Chair B until Tue 07:00", or "Chair B Tue 19:00 to Wed 07:00" when it has not started yet. */
export function busyLabel(b: BusySpan, now: number, tz: string): string {
	return b.start <= now + 60_000
		? `${b.buildName} until ${whenLabel(b.end, now, tz)}`
		: `${b.buildName} ${whenLabel(b.start, now, tz)} to ${whenLabel(b.end, now, tz)}`;
}

/**
 * The card's state line and the "Busy with" spans still to show. A printer that reads "Free now" while
 * another build's planned prints hold it right now reads "Planned for <build> until …" instead (once; the
 * held span leaves the busy list). A running job keeps its own "Printing …" text.
 */
export function heldLine(
	state: { text: string; freeNow: boolean },
	busy: readonly BusySpan[],
	now: number,
	tz: string
): { text: string; rest: BusySpan[] } {
	const [first, ...later] = busy;
	if (state.freeNow && first && first.start <= now + 60_000)
		return {
			text: `Planned for ${first.buildName} until ${whenLabel(first.end, now, tz)}`,
			rest: later
		};
	return { text: state.text, rest: [...busy] };
}

/** The plate a row belongs to, when it exists. */
const plateOf = (view: BuildView, n: number): Plate | undefined =>
	view.plates.find((p) => p.number === n);

/**
 * What "Accept plan" would write: one printer per plate (the printer of its earliest row), leaving out plates
 * that are pinned and plates already planned there.
 */
export function acceptAssignments(
	plan: PlanResult,
	view: BuildView
): { plate: number; printerId: string }[] {
	const first = new Map<number, PlanRow & { printerId: string }>();
	for (const l of plan.lanes)
		for (const r of l.rows) {
			const cur = first.get(r.plate);
			if (!cur || r.start < cur.start) first.set(r.plate, { ...r, printerId: l.printerId });
		}
	const out: { plate: number; printerId: string }[] = [];
	for (const [plate, r] of [...first].sort((a, b) => a[0] - b[0])) {
		const pl = plateOf(view, plate);
		if (!pl || pl.plannedPinned) continue;
		if (pl.plannedPrinterId === r.printerId) continue;
		out.push({ plate, printerId: r.printerId });
	}
	return out;
}

export interface PlanChange {
	plate: number;
	/** Printer the plate was accepted for. */
	fromId: string;
	toId: string;
	toName: string;
}

/**
 * Plates whose accepted printer (unpinned) differs from the printer the live plan now puts them on.
 * Only the printer counts, never timing; pinned, printed and printing plates and plates nobody accepted a
 * printer for are left out. Pass a plan from `planStable` so small score changes do not flip it.
 */
export function planChanges(plan: PlanResult, view: BuildView): PlanChange[] {
	const name = new Map(plan.lanes.map((l) => [l.printerId, l.name]));
	const status = (s: string) => view.state[s]?.status;
	const out: PlanChange[] = [];
	for (const a of acceptAssignments(plan, view)) {
		const pl = plateOf(view, a.plate);
		if (!pl?.plannedPrinterId || pl.plannedPinned) continue;
		if (pl.parts.some((s) => status(s) === 'Printing')) continue;
		if (pl.parts.length && pl.parts.every((s) => status(s) === 'Printed')) continue;
		out.push({
			plate: a.plate,
			fromId: pl.plannedPrinterId,
			toId: a.printerId,
			toName: name.get(a.printerId) ?? 'another printer'
		});
	}
	return out;
}

/** The parts a "Start…" on a plan row would start (what the plate's own Printing control would). */
export function startTarget(
	view: BuildView,
	plate: Plate,
	unitKey: string
): { slugs: string[]; parts: { slug: string; name: string }[]; label: string } {
	const status = (s: string) => view.state[s]?.status;
	const idle = plate.parts.filter((s) => status(s) !== 'Printed' && status(s) !== 'Printing');
	const nameOf = (s: string) => view.parts.find((p) => p.slug === s)?.name ?? s;
	if (plate.perPartRuns) {
		const bits = unitKey.split(':');
		const slug = bits.length >= 3 && idle.includes(bits[1]) ? bits[1] : (idle[0] ?? '');
		return {
			slugs: slug ? [slug] : [],
			parts: [],
			label: slug ? `${nameOf(slug)} run, plate ${plate.number}` : `plate ${plate.number}`
		};
	}
	return { slugs: idle, parts: [], label: `plate ${plate.number}` };
}

// ---- wording -------------------------------------------------------------------------------------

export const localZone = (): string => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch {
		return 'UTC';
	}
};

const clock = (ms: number, tz: string) =>
	new Intl.DateTimeFormat('en-GB', {
		hour: '2-digit',
		minute: '2-digit',
		hour12: false,
		timeZone: tz
	}).format(ms);
const dayOf = (ms: number, tz: string) =>
	new Intl.DateTimeFormat('en-GB', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		timeZone: tz
	}).format(ms);

/**
 * "Today 18:10", "Wed 07:00", "Sat 19 Dec 07:00". Weekday names (never "Tomorrow") so a row reads the
 * same as the planner's reasons ("fits Wed morning").
 */
export function whenLabel(ms: number, now: number, tz: string): string {
	const d = dayKeyIn(ms, tz);
	if (d === dayKeyIn(now, tz)) return `Today ${clock(ms, tz)}`;
	if (ms - now < 6 * 86400_000)
		return `${new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: tz }).format(ms)} ${clock(ms, tz)}`;
	return `${dayOf(ms, tz)} ${clock(ms, tz)}`;
}

/** The planner's printers with every clock time in their reasons worded in the viewer's zone, not the schedule's. */
export const inZone = (printers: readonly PlannerPrinter[], tz: string): PlannerPrinter[] =>
	printers.map((p) => ({ ...p, tz }));

/** "Sat 19 Dec". */
export const dateLabel = (ms: number, tz: string): string => dayOf(ms, tz);
/** "03:10". */
export const clockLabel = clock;

export const durLabel = (ms: number): string => fmtHM(Math.max(0, ms) / 1000);

export interface PrinterNow {
	/** Short state line for the card. */
	text: string;
	/** Free and someone is presumably there: "Start…" may show. */
	freeNow: boolean;
	/** The printer's connection is missing or lost (shown as a quiet tag). */
	notConnected: boolean;
}

/** One card's state line: "Free now", "Printing Plate 6 · done 03:10", "Not connected". */
export function printerNow(
	p: PrinterPublic,
	planner: PlannerPrinter,
	now: number,
	jobs: readonly PlanJob[],
	tz: string
): PrinterNow {
	const manual = p.connection === 'manual';
	const state = p.status?.state;
	const lost = !manual && (!p.status || state === 'offline' || state === 'error');
	if (lost) return { text: 'Not connected', freeNow: false, notConnected: true };
	const busy = planner.busyUntil != null && planner.busyUntil > now;
	if (busy) {
		const job = jobs.find((j) => j.printerId === p.id);
		const what = job?.plate != null ? `Plate ${job.plate}` : 'a print';
		return {
			text: `Printing ${what} · done ${clock(planner.busyUntil!, tz)}`,
			freeNow: false,
			notConnected: manual
		};
	}
	const at = firstAttended(planner.attend, now);
	if (at > now) {
		return {
			text: Number.isFinite(at) ? `Free from ${whenLabel(at, now, tz)}` : 'No time to tend it soon',
			freeNow: false,
			notConnected: manual
		};
	}
	return { text: 'Free now', freeNow: true, notConnected: manual };
}

// ---- "Waiting for filament", one block per filament -----------------------------------------------

export interface WaitPlate {
	plate: number;
	/** The plate's name without a run suffix ("Wheel Rim", not "Wheel Rim (run 1 of 2)"). */
	name: string;
	/** Other filaments that hold this plate too. */
	also: string[];
}

export interface WaitGroup {
	/** The filament's stock key. */
	key: string;
	/** This build's colour slot. */
	role: string;
	/** "Primary PETG". */
	label: string;
	hex: string;
	tpu: boolean;
	/** This build marks the colour not on hand now, and the 'back on' date. */
	notOnHand: boolean;
	backOn: string | null;
	/** Plates (one per plate, however many runs wait) in plate order. */
	plates: WaitPlate[];
	/** Some of the plates wait because the colour is not on hand / because there is not enough. */
	held: boolean;
	short: boolean;
	/** Short: grams left and grams the waiting plates (all their runs) need. */
	leftG: number;
	needG: number;
}

/** "Wheel Rim · Wheel Rims 1 and 4 (run 2 of 2)" -> "Wheel Rim". */
export function waitPlateName(label: string): string {
	return label.replace(/ \(run \d+ of \d+\)$/, '').split(' · ')[0];
}

/**
 * The plan's waiting plates of this build grouped by filament (stock key). A plate that waits on two
 * filaments sits under the first, with the other in `also`. Order: blocks the maker marked or that wait on
 * "not on hand" first, then shortages, the one missing most first; ties by name.
 */
export function waitGroups(waiting: readonly PlanWait[], view: BuildView): WaitGroup[] {
	const by = new Map<string, WaitGroup>();
	for (const w of waiting) {
		let g = by.get(w.key);
		if (!g) {
			const f = view.filaments.find((x) => x.key === w.role);
			g = {
				key: w.key,
				role: w.role,
				label: f ? filamentLabel(f, w.filament) : w.filament,
				hex: f?.hex ?? '#888888',
				tpu: !!f?.tpu,
				notOnHand: !!f?.notOnHand,
				backOn: f?.backOn ?? null,
				plates: [],
				held: false,
				short: false,
				leftG: 0,
				needG: 0
			};
			by.set(w.key, g);
		}
		if (w.kind === 'not-on-hand') g.held = true;
		else {
			g.short = true;
			g.needG += w.needG ?? 0;
			g.leftG = w.leftG ?? g.leftG;
		}
		let p = g.plates.find((x) => x.plate === w.plate);
		if (!p) g.plates.push((p = { plate: w.plate, name: waitPlateName(w.label), also: [] }));
		for (const a of w.also ?? []) if (!p.also.includes(a)) p.also.push(a);
	}
	const out = [...by.values()];
	for (const g of out) g.plates.sort((a, b) => a.plate - b.plate);
	return out.sort(
		(a, b) =>
			Number(b.held || b.notOnHand) - Number(a.held || a.notOnHand) ||
			b.needG - a.needG ||
			(a.label < b.label ? -1 : 1)
	);
}

/** "14 plates wait: Handle Left, Handle Right, Wheel Mount Left, +11 more". */
export function waitLine(plates: readonly WaitPlate[], max = 3): string {
	const n = plates.length;
	const shown = plates.slice(0, max).map((p) => p.name);
	const more = n - shown.length;
	return `${n} ${n === 1 ? 'plate waits' : 'plates wait'}: ${shown.join(', ')}${more > 0 ? `, +${more} more` : ''}`;
}

/** "41 g left · these plates need 3,304 g" (one plate: "this plate"). */
export function shortLine(g: Pick<WaitGroup, 'leftG' | 'needG' | 'plates'>): string {
	return `${fmt(g.leftG)} g left · ${g.plates.length === 1 ? 'this plate needs' : 'these plates need'} ${fmt(g.needG)} g`;
}

/** The Filament card's own wording for a shortage: "Get 4 more spools." */
export function moreSpools(shortG: number): string {
	const n = Math.max(1, Math.ceil(shortG / 1000));
	return `Get ${n} more spool${n > 1 ? 's' : ''}.`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A calendar day 'YYYY-MM-DD' as "Fri 12 Dec" (no zone: it is the maker's own day). */
export function calendarDayLabel(d: string): string {
	const t = new Date(`${d}T00:00:00Z`);
	return Number.isNaN(t.getTime())
		? d
		: `${WEEKDAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
}
