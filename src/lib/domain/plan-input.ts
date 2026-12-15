/**
 * Print planner, Phase 3b: turn a BuildView and the workspace printers into what `planPrints` takes
 * (docs/dev/plans/print-planner.md 3d, 5). Pure: no DB, Svelte or Node imports.
 *
 * What it decides: the runs left per plate, which plates are on a printer right now (excluded, and their
 * printer is busy until the job ends), the mutex groups, which printers each unit may go to (and why not),
 * and each unit's seconds per printer. What it does not: any placing; that is `planner.ts`.
 *
 * v1 limits: a single-run plate that is on a printer with only SOME of its parts (a subset print) is
 * treated as busy whole; the parts left on it are not planned until that print ends. Exception: when
 * every Printing part of the plate is a piece print (`printingPieces`, e.g. 2 of 8 tires), the pieces
 * still to print are planned as one more run after it (`remainderShare`). Keep-out rectangles
 * are not tested (no arrangement on a Plate): bed size only.
 */
import {
	estPerRun,
	filamentStats,
	leftShare,
	roleShares,
	stockKg,
	unitDone,
	unitRunsLeft,
	unitWins,
	units,
	type Unit
} from './accounting.ts';
import { betweenRuns, printingPieces } from './actions.ts';
import { plateSecondsOn } from './plate-time-on.ts';
import { platePieces } from './plate-pieces.ts';
import {
	DEFAULT_HORIZON_MS,
	REPRINT_UNKNOWN_AT,
	type FilamentHold,
	type IneligibleKind,
	type PlanUnit,
	type PlannerPrinter,
	type UnitFilament
} from './planner.ts';
import { defaultRunParts } from './run-choice.ts';
import {
	DEFAULT_CHANGEOVER_MIN,
	attendedIntervals,
	isConstrained,
	validDate,
	zonedToUtc,
	type PrinterSchedule
} from './schedule-windows.ts';
import type { BuildView, FilamentRole, Plate } from './types.ts';

export interface PlanBed {
	bedX: number;
	bedY: number;
}

/** A workspace printer with what the planner needs; the caller resolves the catalog (bed, slots, TPU). */
export interface PlanInputPrinter {
	id: string;
	name: string;
	catalogId: string | null;
	schedule?: PrinterSchedule | null;
	/** Held by something the build does not know about (another build's live job), ms. */
	busyUntil?: number | null;
	/** Catalog bed; null/absent = unknown (manual or custom printer). */
	bed?: PlanBed | null;
	/** Catalog filament slots (the schedule's `slots` wins); absent = no limit known. */
	slots?: number | null;
	/** Catalog default for TPU (the schedule's `tpu` wins); absent = unknown. */
	tpu?: boolean | null;
	/** Typed speed factor for plates without this printer's own figure (see `plateSecondsOn`). */
	speedFactor?: number | null;
}

/** A live printer job of this build. */
export interface PlanJob {
	printerId: string | null;
	plate: number | null;
	/** Parts the job covers (perPartRuns plates); absent = unknown. */
	slugs?: string[];
	remainingSec: number | null;
}

export interface PlanInputOpts {
	now: number;
	horizonMs?: number;
	jobs?: readonly PlanJob[];
	/** Default 10 minutes. */
	defaultChangeoverMin?: number;
	/** The bed a plate was arranged for; default: the build's printer (or its layout's bed). */
	plateBed?: (plate: Plate) => PlanBed | null;
}

export interface PlanInputs {
	units: PlanUnit[];
	printers: PlannerPrinter[];
	/** Plates on a printer with no known lane (a manual start), and when they should end. */
	printingSomewhere: { plate: number; until: number }[];
}

/**
 * A printer's attended intervals for the planner: [] = always attended (no weekly windows, no date
 * overrides). A schedule that does limit time but has no attended time in range (every day away) gets one
 * unreachable interval, because an empty list would read as "always attended".
 */
function attendOf(
	schedule: PrinterSchedule | null | undefined,
	from: number,
	to: number
): [number, number][] {
	if (!schedule || !isConstrained(schedule)) return [];
	// The plan now looks up to a year ahead, so the intervals are cached per schedule and hour: the plan
	// re-runs on every printer event and minute tick, and the intervals only change with the schedule. The
	// window starts at the top of the hour (an interval that began a few minutes ago is harmless).
	const f = Math.floor(from / 3_600_000) * 3_600_000;
	const key = `${f}|${to - from}|${JSON.stringify([schedule.tz, schedule.windows, schedule.overrides])}`;
	let iv = attendCache.get(key);
	if (!iv) {
		iv = attendedIntervals(schedule, f, f + (to - from));
		if (!iv.length) iv = [[Infinity, Infinity]];
		if (attendCache.size >= 24) attendCache.delete(attendCache.keys().next().value!);
		attendCache.set(key, iv);
	}
	return iv.map(([s, e]) => [s, e]);
}
const attendCache = new Map<string, [number, number][]>();

/** Does a plate arranged for `plate` fit a printer with `printer` (the `kitLayoutFor` rule: within half a mm)? */
export function plateFitsBed(plate: PlanBed, printer: PlanBed): boolean {
	return plate.bedX <= printer.bedX + 0.5 && plate.bedY <= printer.bedY + 0.5;
}

const num = (n: number) => String(Math.round(n * 10) / 10);

// ---- filament stock --------------------------------------------------------------------------------

/**
 * The key a filament's stock is counted under. The hosted edition has no Spoolman, so each build counts its
 * own spools and the key is private to the build's slot (`b:<build>:<role>`). The app keeps no catalog
 * filament id on a slot (only its name, material and colour), so nothing is shared between builds.
 */
export function stockKeyOf(buildId: string, f: Pick<FilamentRole, 'key'>): string {
	return `b:${buildId}:${f.key}`;
}

/** What one filament slot of one build says about stock (see `stockEntries`); plain data, safe to send to the client. */
export interface StockEntry {
	key: string;
	role: string;
	name: string;
	/** Grams on hand by the stock model the Filament card uses (app spools); null = unknown. */
	haveG: number | null;
	/** Grams already used that `haveG` does not know of yet (the card's `used`). */
	usedG: number;
	notOnHand: boolean;
	/** 'YYYY-MM-DD' (the viewer's zone) or null. */
	backOn: string | null;
}

/**
 * Every filament slot of a build as a stock entry, from `filamentStats` (the Filament card's own
 * numbers: the app's spools minus the grams used). Stock is
 * unknown (it never blocks a plan) when no spool was ever entered (0 kg): that is a build nobody counted, not an empty shelf.
 */
export function stockEntries(view: BuildView): StockEntry[] {
	const byRole = new Map(filamentStats(view).map((s) => [s.role, s]));
	return view.filaments.map((f) => {
		const s = byRole.get(f.key);
		const counted = !!s && stockKg(f) > 0;
		return {
			key: stockKeyOf(view.build.id, f),
			role: f.key,
			name: f.name,
			haveG: counted ? s.haveGrams : null,
			usedG: counted ? s.used : 0,
			notOnHand: !!f.notOnHand,
			backOn: f.backOn ?? null
		};
	});
}

/** A 'YYYY-MM-DD' as local midnight (ms) in `tz`; null when it is not a real date. */
export function backOnMs(date: string | null | undefined, tz: string): number | null {
	if (!validDate(date)) return null;
	return zonedToUtc(
		Number(date.slice(0, 4)),
		Number(date.slice(5, 7)),
		Number(date.slice(8, 10)),
		0,
		tz
	);
}

/**
 * The planner's `stock` and `holds` from the entries of every build in the plan.
 * - Grams left per key: the entries' `haveG` minus every entry's `usedG` (each build's not-yet-deducted prints come off its pool), never below 0. Any entry that does not know
 *   its stock makes the key unknown.
 * - Not on hand per key: if ANY entry sharing the key is marked, the key is held. A hold ends at local
 *   midnight of `backOn` in `tz`; a date already reached ends it, and a mark with no date holds with no end.
 *   Of several holds the one that ends last wins, an open one beating any date.
 */
export function combineStock(
	entries: readonly StockEntry[],
	now: number,
	tz: string
): { stock: Record<string, number | null>; holds: Record<string, FilamentHold> } {
	const have = new Map<string, number | null>();
	const used = new Map<string, number>();
	const holds: Record<string, FilamentHold> = {};
	for (const e of entries) {
		const cur = have.get(e.key);
		have.set(e.key, e.haveG == null || cur === null ? null : (cur ?? e.haveG));
		used.set(e.key, (used.get(e.key) ?? 0) + e.usedG);
		if (!e.notOnHand) continue;
		const until = e.backOn ? backOnMs(e.backOn, tz) : null;
		if (until != null && until <= now) continue; // back already
		const h = holds[e.key];
		if (!h) holds[e.key] = { until };
		else if (h.until != null) h.until = until == null ? null : Math.max(h.until, until);
	}
	const stock: Record<string, number | null> = {};
	for (const [k, g] of have) stock[k] = g == null ? null : Math.max(0, g - (used.get(k) ?? 0));
	return { stock, holds };
}

/** Grams one run of `u` takes by stock key: the plate's or part's weight split over its filaments. */
function unitFilaments(
	view: BuildView,
	u: Unit,
	pl: Plate,
	share: number,
	printers: readonly PlanInputPrinter[]
): UnitFilament[] {
	const per = estPerRun(view, u) * share;
	const shares = roleShares(view, u);
	const out: UnitFilament[] = [];
	for (const [role, w] of Object.entries(shares)) {
		const f = view.filaments.find((x) => x.key === role);
		if (!f) continue;
		// A printer's own figure for the plate (its slice or typed numbers) wins on that printer.
		const gramsOn: Record<string, number> = {};
		if (!pl.perPartRuns)
			for (const pr of printers) {
				const fig = pl.printerFigures?.[pr.id];
				if (!fig) continue;
				const byRole = fig.filamentGrams ?? {};
				const g =
					byRole[role] != null && Object.keys(byRole).some((r) => r in shares)
						? byRole[role]
						: fig.grams && fig.grams > 0
							? fig.grams * w
							: null;
				if (g != null && g > 0) gramsOn[pr.id] = g * share;
			}
		out.push({
			key: stockKeyOf(view.build.id, f),
			role,
			name: f.name,
			...(f.material || f.tpu
				? { material: f.tpu && !/tpu/i.test(f.material ?? '') ? 'TPU' : f.material }
				: {}),
			...(f.hex ? { hex: f.hex } : {}),
			grams: per * w,
			...(Object.keys(gramsOn).length ? { gramsOn } : {})
		});
	}
	return out;
}

/**
 * The share of a single-run plate still to print once the pieces now on the printer are counted as
 * done, or null when the plate is not in that case (a part printing whole, a perPartRuns or multi-run
 * plate) or nothing is left. Same per-piece share the Print page shows ("6 remaining": `leftShare`).
 */
function remainderShare(view: BuildView, pl: Plate): number | null {
	if (pl.perPartRuns || Math.max(1, pl.runs || 1) !== 1) return null;
	const state = { ...view.state };
	let partial = false;
	let left = false;
	for (const slug of pl.parts) {
		const st = view.state[slug];
		if (!st || st.status === 'Printed') continue;
		if (st.status === 'Printing' && !betweenRuns(view, slug)) {
			const on = printingPieces(view, slug);
			if (!on) return null; // printing whole: the plate stays busy whole
			partial = true;
			const mine = platePieces(view, pl, slug);
			const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
			const todo = (mine ?? Array.from({ length: n }, (_, i) => i)).filter(
				(i) => !on.includes(i) && !st.comps?.[String(i)]
			);
			if (todo.length) left = true;
			state[slug] = {
				...st,
				comps: { ...st.comps, ...Object.fromEntries(on.map((i) => [String(i), true])) }
			};
		} else left = true;
	}
	if (!partial || !left) return null;
	return leftShare({ ...view, state }, pl.parts, pl.number);
}

interface Busy {
	/** Parts on the printer (perPartRuns plates); 'all' otherwise. */
	parts: Set<string> | 'all';
	until: number;
	printerId: string | null;
}

/**
 * Reprint priority: when a part of the unit is waiting for a reprint (status Reprint), when it failed (ms): the
 * latest failed run of those parts (`createdAt`, else the run's date at 00:00 UTC), `REPRINT_UNKNOWN_AT` when no
 * failed run is known (a status set by hand). undefined = the unit is not a reprint.
 */
export function reprintTime(view: BuildView, slugs: string[]): number | undefined {
	const waiting = slugs.filter((s) => view.state[s]?.status === 'Reprint');
	if (!waiting.length) return undefined;
	let at: number | null = null;
	for (const run of view.runs ?? []) {
		if (run.result !== 'Failed') continue;
		const hit = waiting.some((s) => run.partSlug === s || run.partSlugs?.includes(s));
		if (!hit) continue;
		const t = run.createdAt ?? Date.parse(`${run.date}T00:00:00Z`);
		if (Number.isFinite(t) && (at == null || t > at)) at = t;
	}
	return at ?? REPRINT_UNKNOWN_AT;
}

export function planInputs(
	view: BuildView,
	printers: readonly PlanInputPrinter[],
	opts: PlanInputOpts
): PlanInputs {
	const { now } = opts;
	const horizonMs = opts.horizonMs ?? DEFAULT_HORIZON_MS;
	const changeoverDefault = opts.defaultChangeoverMin ?? DEFAULT_CHANGEOVER_MIN;
	const jobs = opts.jobs ?? [];

	// ---- busy plates: a Printing part (not between runs) or a live linked job
	const busy = new Map<number, Busy>();
	const touch = (plate: number, b: Busy, estimate = false) => {
		const cur = busy.get(plate);
		if (!cur) return void busy.set(plate, b);
		// a live job knows better than a Printing part's started-at plus estimate
		if (!estimate) {
			cur.until = Math.max(cur.until, b.until);
			cur.printerId ??= b.printerId;
		}
		if (cur.parts !== 'all' && b.parts !== 'all')
			b.parts.forEach((s) => (cur.parts as Set<string>).add(s));
		else cur.parts = 'all';
	};
	const plateOfPrinting = (slug: string): Plate | null => {
		const on = view.plates.filter((p) => p.parts.includes(slug));
		if (on.length > 1) {
			const pcs = printingPieces(view, slug);
			if (pcs) {
				const hit = on.find((p) => platePieces(view, p, slug)?.some((i) => pcs.includes(i)));
				if (hit) return hit;
			}
			for (const j of view.liveJobPlates ?? []) {
				const hit =
					j.plate != null && j.slugs.includes(slug) ? on.find((p) => p.number === j.plate) : null;
				if (hit) return hit;
			}
		}
		return on[0] ?? null;
	};
	const jobUntil = (j: PlanJob) =>
		j.remainingSec != null ? now + Math.max(0, j.remainingSec) * 1000 : null;
	for (const j of jobs) {
		const pl = j.plate != null ? view.plates.find((p) => p.number === j.plate) : undefined;
		if (!pl) continue;
		const until = jobUntil(j) ?? now + (pl.estSeconds ?? 0) * 1000;
		touch(pl.number, {
			parts: pl.perPartRuns
				? new Set(j.slugs?.length ? j.slugs : (defaultRunParts(view, pl.number) ?? []))
				: 'all',
			until,
			printerId: j.printerId
		});
	}
	for (const [slug, st] of Object.entries(view.state)) {
		if (st.status !== 'Printing' || betweenRuns(view, slug)) continue;
		const pl = plateOfPrinting(slug);
		if (!pl) continue;
		const est = st.runEstSeconds ?? pl.estSeconds ?? 0;
		const started = st.startedAt ? Date.parse(st.startedAt) : NaN;
		const until = Number.isFinite(started) ? Math.max(now, started + est * 1000) : now + est * 1000;
		touch(
			pl.number,
			{ parts: pl.perPartRuns ? new Set([slug]) : 'all', until, printerId: null },
			true
		);
	}

	// ---- printers
	const planPrinters: PlannerPrinter[] = printers.map((p) => {
		let busyUntil = p.busyUntil != null && p.busyUntil > now ? p.busyUntil : null;
		for (const b of busy.values())
			if (b.printerId === p.id) busyUntil = Math.max(busyUntil ?? 0, b.until) || null;
		return {
			id: p.id,
			name: p.name,
			busyUntil: busyUntil && busyUntil > now ? busyUntil : null,
			attend: attendOf(p.schedule, now, now + horizonMs + 3 * 86400_000),
			changeoverSec: Math.max(0, (p.schedule?.changeoverMin ?? changeoverDefault) * 60),
			tz: p.schedule?.tz,
			...(p.schedule?.prefer ? { prefer: p.schedule.prefer } : {})
		};
	});
	const printingSomewhere = [...busy.entries()]
		.filter(([, b]) => !b.printerId)
		.map(([plate, b]) => ({ plate, until: b.until }))
		.sort((a, b) => a.plate - b.plate);

	// ---- units
	const roleInfo = new Map(view.filaments.map((f) => [f.key, f]));
	const plateBedOf = (pl: Plate): PlanBed | null => {
		if (opts.plateBed) return opts.plateBed(pl);
		const b = view.printer ?? view.layoutPrinter ?? null;
		return b && b.bedX > 0 && b.bedY > 0 ? { bedX: b.bedX, bedY: b.bedY } : null;
	};
	const out: PlanUnit[] = [];

	for (const u of units(view)) {
		const pl = view.plates.find((p) => p.number === u.plate);
		if (!pl || u.plate <= 0 || unitDone(view, u)) continue;
		const b = busy.get(pl.number);
		const busyHere = !!b && (!pl.perPartRuns || b.parts === 'all' || b.parts.has(u.key));
		// only some pieces on the printer: the rest is one more run after it, not a busy plate
		const rest = busyHere ? remainderShare(view, pl) : null;
		const isBusy = busyHere && rest == null;
		const runsLeft = unitRunsLeft(view, u) - (isBusy ? 1 : 0);
		if (runsLeft <= 0) continue;
		const wins = unitWins(view, u) + (isBusy ? 1 : 0);
		const runs = Math.max(1, pl.runs || 1);
		// a single-run plate with parts or pieces already done prints less
		const share =
			rest ?? (runs === 1 && !pl.perPartRuns ? leftShare(view, pl.parts, pl.number) : 1);

		const slugs = u.parts.map((p) => p.slug);
		const roles = [...new Set(u.parts.map((p) => p.role))];
		const tpuRoles = roles.filter((r) => {
			const f = roleInfo.get(r);
			return !!f && (f.tpu || /tpu/i.test(f.material ?? ''));
		});
		const mutex = [`plate:${pl.number}`];
		if (!pl.perPartRuns && pl.parts.length === 1 && u.parts[0]?.copies)
			mutex.push(`copies:${pl.parts[0]}`);
		for (const s of slugs) if (platePieces(view, pl, s)) mutex.push(`split:${s}`);
		const pinned = pl.plannedPinned && pl.plannedPrinterId ? pl.plannedPrinterId : undefined;
		// a manual move (pin and re-flow): its place in the printer's queue (see planner.ts, "Manual moves")
		const pinPos = pinned && pl.plannedPinPos != null ? pl.plannedPinPos : undefined;
		const pinAfter = pinPos != null && pl.plannedPinAfter ? pl.plannedPinAfter : undefined;
		const bed = plateBedOf(pl);
		const partName = pl.perPartRuns ? (u.parts[0]?.name ?? u.key) : null;

		const fil = unitFilaments(view, u, pl, share, printers);
		const reprintAt = reprintTime(view, slugs);

		// the same plate cannot print twice at once: later runs follow the one on the printer
		for (let r = 0; r < runsLeft; r++) {
			const run = wins + r + 1;
			const seconds: PlanUnit['secondsOn'] = {};
			const ineligible: Record<string, string> = {};
			const ineligibleKind: Record<string, IneligibleKind> = {};
			const caveats: Record<string, string> = {};
			for (const pr of printers) {
				const fig = pl.printerFigures?.[pr.id];
				const hasFigure = !!fig?.estSeconds && fig.estSeconds > 0;
				const t = plateSecondsOn(pl, pr.id, { speedFactor: pr.speedFactor ?? undefined });
				if (t.seconds == null) {
					ineligible[pr.id] = 'no time estimate for this plate yet';
					ineligibleKind[pr.id] = 'no-time';
					continue;
				}
				if (!hasFigure) {
					if (bed && pr.bed) {
						if (!plateFitsBed(bed, pr.bed)) {
							ineligible[pr.id] =
								`bed ${num(pr.bed.bedX)} × ${num(pr.bed.bedY)} is smaller than the plate's ${num(bed.bedX)} × ${num(bed.bedY)}`;
							ineligibleKind[pr.id] = 'too-big';
							continue;
						}
					} else caveats[pr.id] = 'bed size unknown, check it fits';
				}
				const slots = pr.schedule?.slots ?? pr.slots ?? null;
				if (slots != null && roles.length > slots) {
					ineligible[pr.id] =
						`needs ${roles.length} filaments, has ${slots} slot${slots === 1 ? '' : 's'}`;
					ineligibleKind[pr.id] = 'too-few-slots';
					continue;
				}
				if (tpuRoles.length) {
					const tpu = pr.schedule?.tpu ?? pr.tpu ?? null;
					if (tpu === false) {
						ineligible[pr.id] = 'does not print TPU';
						ineligibleKind[pr.id] = 'no-tpu';
						continue;
					}
					if (tpu == null)
						caveats[pr.id] = [caveats[pr.id], 'TPU not confirmed for this printer']
							.filter(Boolean)
							.join('; ');
				}
				seconds[pr.id] = {
					seconds: Math.max(60, Math.round(t.seconds * share)),
					source: t.source ?? 'plate',
					approx: t.approx || share < 1
				};
			}
			const label =
				(partName
					? `${pl.name || `Plate ${pl.number}`} · ${partName}`
					: pl.name || `Plate ${pl.number}`) + (runs > 1 ? ` (run ${run} of ${runs})` : '');
			out.push({
				key: partName ? `${pl.number}:${u.key}:${run}` : `${pl.number}:${run}`,
				plate: pl.number,
				label,
				secondsOn: seconds,
				ineligible,
				...(Object.keys(ineligibleKind).length ? { ineligibleKind } : {}),
				...(Object.keys(caveats).length ? { caveats } : {}),
				mutex,
				slugs,
				...(pinned ? { pinned } : {}),
				...(pinPos != null ? { pinPos } : {}),
				...(pinAfter ? { pinAfter } : {}),
				...(busyHere && b ? { notBefore: b.until } : {}),
				// only the next run of a unit waits for its reprint; later runs of a multi-run plate are plain
				...(reprintAt != null && r === 0 ? { reprintAt } : {}),
				filaments: fil,
				order:
					pl.number * 10000 +
					(pl.perPartRuns
						? Math.max(
								0,
								slugs.length
									? view.plates.find((x) => x.number === pl.number)!.parts.indexOf(slugs[0])
									: 0
							) * 100
						: 0) +
					run
			});
		}
	}
	out.sort((a, b) => a.order - b.order);
	return { units: out, printers: planPrinters, printingSomewhere };
}
