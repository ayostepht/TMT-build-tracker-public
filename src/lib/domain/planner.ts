/**
 * Print planner, Phase 3b: which plate goes on which printer and when (docs/dev/plans/print-planner.md 3d).
 * Pure and deterministic for a fixed `now`: an event-driven greedy "minimum idle, then longest first".
 * It knows nothing about BuildView; `plan-input.ts` turns a build and its printers into these inputs.
 *
 * Several builds in one plan (one shared plan per workspace): units of other builds carry `buildId`,
 * `buildName` and `priority` (0 = first). Among the candidates at a start instant the highest-priority
 * build's unit wins, unless a lower-priority unit wastes more than `GAP_FILL_MS` less idle time (the night
 * slot nothing of the first build fits goes to the second build's long plate). A lower-priority unit is
 * also held back when it would keep a higher-priority unit waiting on a mutex group. Mutex groups and unit
 * keys are per build. Units with no `buildId` (the build being looked at) behave exactly as in a plan of
 * one build.
 *
 * Filament (Phase 4): a unit lists the grams it needs per filament (`filaments`, keyed by a stock key; the hosted
 * edition has no shared pools, each build's slot has its own). With `opts.stock` (grams left per key; a missing
 * key = unknown, which never blocks) the planner keeps a running total as it places prints: a unit that would
 * take more than is left is not planned and goes to `waiting`. With `opts.holds` ("not on hand", per key) a
 * unit that needs a held filament is planned from the hold's end (`until`, ms), or, with no date, goes to
 * `waiting` too. Placement order is time order, so the running total follows the plan, not build priority.
 *
 * Manual moves (pin and re-flow): a plate moved by hand is pinned to a printer AND to a place in its queue.
 * A unit with `pinPos` is a manual pin: it takes the printer before any other unit does (even a higher
 * priority build's), and everything else flows around it. Several manual pins of one printer go in
 * `pinPos` order (smaller first; the server gives a "print this next" a smaller one than every pin there).
 * `pinAfter` ("print after plate 7") holds the unit back until that unit is placed; it is a queue order, not
 * a clock time. A unit that is done, gone, waiting for filament or not plannable no longer holds anything
 * back, so a stale anchor simply means "next". Anchors that can never resolve (a cycle, a unit past the
 * horizon) are released once nothing else can be placed. A pin with no `pinPos` (the plain "pin to printer"
 * of the plan list) behaves as before: it only fixes the printer.
 *
 * Reprint priority (maintainer, 2026-12-15): a unit with `reprintAt` (a plate waiting for a reprint after a
 * failed print) is chosen before units not yet started, on a printer that can print it; several reprints go
 * oldest failure first. It only reorders the AUTOMATIC units that are open on the printer being filled:
 *  - a manual pin (`pinPos`) still takes its printer first, and a `pinAfter` unit still waits for its anchor,
 *    so a reprint never jumps a hand-made order or an anchor chain;
 *  - a plain pin (printer only) keeps its printer; the reprint rule then orders it like any other unit;
 *  - eligibility is untouched (TPU refusals, bed, slots, preferences, print hours, filament on hand): a
 *    reprint nobody can print is unplaced, one short of filament waits, one a printer refuses never goes there;
 *  - across builds a reprint goes first too (maintainer, 2026-12-15): on each printer every waiting reprint of
 *    the workspace is placed before plates not yet started, oldest failure first, then by build priority (and
 *    the usual tie-breaks); build priority and gap-filling only order the plates that are not reprints.
 *
 * Printer preferences (`PlannerPrinter.prefer`, see printer-prefs.ts): soft. A plate that matches a printer's
 * preferences scores `PREFER_SLACK_MS` better there, and a printer that does NOT match leaves the plate to a
 * matching printer that can finish it no more than `PREFER_SLACK_MS` later than itself; when the matching
 * printer would finish it more than that later (busy, away), the plate goes to the sooner printer and its reason
 * says so ("Bench: Garage preferred but busy until Fri 18:30").
 *
 * The printer type here is `PlannerPrinter` (not `PlanPrinter`): `types.ts` already exports a
 * `PlanPrinter` for the workspace printer list of the view.
 */
import { unitPrefMatches, listLabels, type PrefMatch, type PrinterPrefs } from './printer-prefs.ts';
import { clockTime, weekdayShort } from './format.ts';
import { clockIn, dayKeyIn, firstAttended, weekdayIn } from './schedule-windows.ts';

export interface PlanSeconds {
	seconds: number;
	source: string;
	approx: boolean;
}

/** Why a printer cannot print a unit, as a code (the text is in `PlanUnit.ineligible`). */
export type IneligibleKind = 'no-time' | 'too-big' | 'no-tpu' | 'too-few-slots';

/** One unit of one build: what a manual pin anchors to ("after plate 7"). `unitKey` is `PlanUnit.key`. */
export interface UnitRef {
	buildId: string;
	unitKey: string;
}

export interface PlanUnit {
	/** `${plate}:${run}`, or `${plate}:${slug}:${run}` on a perPartRuns plate. */
	key: string;
	plate: number;
	label: string;
	/** Seconds on each ELIGIBLE printer, by printer id. */
	secondsOn: Record<string, PlanSeconds>;
	/** printerId -> why the unit cannot go there ("bed 256 x 256 is smaller than the plate's 350 x 320"). */
	ineligible: Record<string, string>;
	/** Caveats on eligible printers, by printer id ("bed size unknown, check it fits"). Shown, never blocking. */
	caveats?: Record<string, string>;
	/** Units sharing a group never overlap in time: 'plate:7', 'copies:tires', 'split:harness-straps'. */
	mutex: string[];
	/** Why each ineligible printer is (a code for `ineligible`, for UI and move validation). */
	ineligibleKind?: Record<string, IneligibleKind>;
	/** The planner may not move this: the printer it must go to. */
	pinned?: string;
	/**
	 * Manual move: order among the manual pins of `pinned` (smaller prints first). Set = this unit takes its
	 * printer before any unpinned unit does. Absent on a plain pin.
	 */
	pinPos?: number;
	/** Manual move: print after this unit (absent = next). */
	pinAfter?: UnitRef;
	/** Part slugs on the unit (printer preferences by part). */
	slugs?: string[];
	/** Earliest start (ms): the same plate is on a printer until then. */
	notBefore?: number;
	/** Sort key: plate number, then run. */
	order: number;
	/** Another build of the workspace (absent = the build the plan is for). Its keys and mutexes are its own. */
	buildId?: string;
	buildName?: string;
	/** Build priority, 0 = first (default 0). */
	priority?: number;
	/**
	 * Reprint priority: set on the next run of a plate with a part waiting for a reprint after a failed
	 * print. The value is when that print failed (ms; `REPRINT_UNKNOWN_AT` when no failed run is known).
	 */
	reprintAt?: number;
	/** Grams of each filament one run needs (absent or empty = unknown, never blocks). */
	filaments?: UnitFilament[];
}

/** `PlanUnit.reprintAt` of a reprint with no known failure time: it goes after the dated ones. */
export const REPRINT_UNKNOWN_AT = Number.MAX_SAFE_INTEGER;

/** One filament a unit needs. `key` is the stock key (see `stockKeyOf` in plan-input.ts). */
export interface UnitFilament {
	key: string;
	/** The build's colour slot (the role key): what the "Not on hand" toggle in the list switches. */
	role: string;
	/** "Galaxy Black". */
	name: string;
	/** "TPU 95A": printer preferences by material. */
	material?: string;
	/** '#rrggbb': printer preferences by colour, and "same colour" swaps. */
	hex?: string;
	/** Grams one run takes (0 = unknown). */
	grams: number;
	/** Grams on a printer that has its own figure for the plate, by printer id; falls back to `grams`. */
	gramsOn?: Record<string, number>;
}

/** "Not on hand" for one stock key: the plan skips prints that need it until `until` (ms), or without a date. */
export interface FilamentHold {
	until: number | null;
}

/** A plate the planner left out for want of a filament. */
export interface PlanWait {
	unitKey: string;
	plate: number;
	label: string;
	/** "Galaxy Black: 120 g left, this plate needs 340 g" or "Not on hand: Galaxy Black". */
	reason: string;
	kind: 'stock' | 'not-on-hand';
	/** The filament that stops it: its colour slot and name (for the inline toggle). */
	role: string;
	filament: string;
	/** The stock key of that filament: waits on the same key group together in the list. */
	key: string;
	/** Other filaments that hold this plate too ("also Accent PETG"). */
	also?: string[];
	/** Stock waits: grams this plate would take of the filament, and what is left of it once everything else is placed. */
	needG?: number;
	leftG?: number;
	buildId?: string;
	buildName?: string;
}

export interface PlanOpts {
	now: number;
	horizonMs?: number;
	/** Grams left by stock key; a key that is absent or null is unknown and never blocks. */
	stock?: Record<string, number | null>;
	/** Filaments that are not on hand, by stock key. */
	holds?: Record<string, FilamentHold>;
	/**
	 * The id of the build whose units have no `buildId` (the build the plan is for). Needed to resolve
	 * `pinAfter` anchors that name that build; without it they do not match units that have no `buildId`.
	 */
	selfBuildId?: string;
}

/** A unit's identity across builds: unit keys only repeat between builds. */
export const unitUid = (u: { key?: string; unitKey?: string; buildId?: string }): string =>
	`${u.buildId ? `${u.buildId}\u0001` : ''}${u.key ?? u.unitKey}`;

export interface PlannerPrinter {
	id: string;
	name: string;
	/** A live job (or a manual Printing part) holds the printer until then (ms), null when idle. */
	busyUntil: number | null;
	/** Absolute attended `[start, end)` intervals (ms), sorted; [] = no schedule = always attended. */
	attend: [number, number][];
	changeoverSec: number;
	/** IANA zone for the clock times in reasons (the schedule's; default: the machine's). */
	tz?: string;
	/** Locale for those clock times (the viewer's); unset keeps the 24 h "HH:MM" wording. */
	locale?: string;
	/** Soft preferences (`PrinterSchedule.prefer`). */
	prefer?: PrinterPrefs | null;
}

export interface PlanRow {
	unitKey: string;
	plate: number;
	label: string;
	printerId: string;
	/** Print start and end (ms); the changeover that follows is not part of the row. */
	start: number;
	end: number;
	/** The printer's `end` plus changeover: when it can take the next print. */
	freeAt: number;
	/** One line for the UI. */
	reason: string;
	approx: boolean;
	/** The unit is pinned to this printer (a plain pin or a manual move). */
	pinned?: boolean;
	/** The unit was moved by hand (it has a place in this printer's queue: `pinPos`). */
	manual?: boolean;
	pinPos?: number;
	/** Manual move: the unit it prints after, while that unit is still in the plan; absent = next. */
	after?: { buildId?: string; unitKey: string; label: string };
	/** What of this printer's preferences the plate matches ("TPU", "Galaxy Black"); absent = no match. */
	preferred?: string[];
	/** A printer that prefers this plate but was not used: it would have started it at `at` (ms). */
	preferredElsewhere?: { printerId: string; name: string; at: number; labels: string[] };
	/** Set on rows of another build. */
	buildId?: string;
	buildName?: string;
}

export interface PlanLane {
	printerId: string;
	name: string;
	rows: PlanRow[];
}

export interface PlanMiss {
	unitKey: string;
	plate: number;
	label: string;
	reason: string;
	buildId?: string;
	buildName?: string;
}

export interface PlanResult {
	/** One lane per input printer, in input order, rows in time order. */
	lanes: PlanLane[];
	/** No printer can print it, or its pin cannot be honoured. */
	unplaced: PlanMiss[];
	/** Would start after the safety cap (365 days out): not planned, too far out. */
	beyondHorizon: PlanMiss[];
	/** Left out for want of a filament: not enough left, or not on hand with no date. */
	waiting: PlanWait[];
	/** The latest end of any placed row or busy printer; null when there is nothing to print or wait for. */
	projectedFinish: number | null;
	/** Every unit was placed. */
	complete: boolean;
}

/**
 * The plan runs until every plannable unit is placed; this is only a safety cap (365 days) so a pathological
 * input (a printer that is almost never attended, a print that never fits) cannot loop forever. Units that
 * would start past it are listed as "Not planned: too far out" and never happen in practice.
 */
export const DEFAULT_HORIZON_MS = 365 * 86400_000;

/**
 * A lower-priority build's unit takes a slot from a higher-priority one only when it wastes this much
 * less idle time (the "gap-fill" of a shared plan).
 */
export const GAP_FILL_MS = 60 * 60_000;

/**
 * A printer's preferences are soft: a plate goes to the printer that prefers it unless another printer would
 * finish it MORE than this much sooner (4 hours: a preferred printer that is merely busy for the next
 * print keeps its plates, one that is away or booked until tomorrow does not). The same amount is the score
 * bonus a matching plate gets on a printer that prefers it.
 */
export const PREFER_SLACK_MS = 4 * 3600_000;

interface Placed {
	start: number;
	end: number;
}

const BIG = 1e15;

export function planPrints(
	units: readonly PlanUnit[],
	printers: readonly PlannerPrinter[],
	opts: PlanOpts
): PlanResult {
	const { now } = opts;
	const horizonEnd = now + (opts.horizonMs ?? DEFAULT_HORIZON_MS);
	const lanes: PlanLane[] = printers.map((p) => ({ printerId: p.id, name: p.name, rows: [] }));
	const lane = new Map(lanes.map((l) => [l.printerId, l]));
	const byId = new Map(printers.map((p) => [p.id, p]));
	const idx = new Map(printers.map((p, i) => [p.id, i]));
	const unplaced: PlanMiss[] = [];
	const beyond: PlanMiss[] = [];
	const miss = (u: PlanUnit, reason: string): PlanMiss => ({
		unitKey: u.key,
		plate: u.plate,
		label: u.label,
		reason,
		...(u.buildId ? { buildId: u.buildId, buildName: u.buildName } : {})
	});

	// Units that can never be placed: no eligible printer, or the pin cannot be honoured.
	const todo: PlanUnit[] = [];
	const waitFil: PlanWait[] = [];
	/** Plates left out for stock: the reason is worded at the end, with what is left once everything else is placed. */
	const stockWaits: { key: string; need: number; w: PlanWait }[] = [];
	const uidOf = unitUid;
	const prio = (u: PlanUnit) => u.priority ?? 0;
	const wait = (
		u: PlanUnit,
		f: UnitFilament,
		kind: PlanWait['kind'],
		reason: string,
		also: string[] = []
	): PlanWait => ({
		unitKey: u.key,
		plate: u.plate,
		label: u.label,
		reason,
		kind,
		role: f.role,
		filament: f.name,
		key: f.key,
		...(also.length ? { also } : {}),
		...(u.buildId ? { buildId: u.buildId, buildName: u.buildName } : {})
	});
	/** Not-on-hand holds: a dated one delays the unit, one with no date takes it out of the plan. */
	const held = (u: PlanUnit): PlanUnit | PlanWait => {
		let until = u.notBefore ?? 0;
		let delayed = false;
		for (const f of u.filaments ?? []) {
			const h = opts.holds?.[f.key];
			if (!h) continue;
			if (h.until == null) {
				const rest = (u.filaments ?? []).filter(
					(x) => x.key !== f.key && opts.holds?.[x.key] && opts.holds[x.key].until == null
				);
				return wait(u, f, 'not-on-hand', `Not on hand: ${f.name}`, [
					...new Set(rest.map((x) => x.name))
				]);
			}
			if (h.until > now) {
				until = Math.max(until, h.until);
				delayed = true;
			}
		}
		return delayed ? { ...u, notBefore: until } : u;
	};
	for (const u0 of [...units].sort(
		(a, b) => prio(a) - prio(b) || a.order - b.order || (uidOf(a) < uidOf(b) ? -1 : 1)
	)) {
		const h = held(u0);
		if ('reason' in h) {
			waitFil.push(h);
			continue;
		}
		const u = h;
		const eligible = Object.keys(u.secondsOn).filter((id) => byId.has(id));
		if (u.pinned) {
			if (!byId.has(u.pinned))
				unplaced.push(miss(u, 'Pinned to a printer that is no longer in the workspace.'));
			else if (!u.secondsOn[u.pinned])
				unplaced.push(
					miss(
						u,
						`Pinned to ${byId.get(u.pinned)!.name}, which cannot print it: ${u.ineligible[u.pinned] ?? 'no time known'}.`
					)
				);
			else todo.push(u);
		} else if (!eligible.length) unplaced.push(miss(u, noPrinterReason(u, printers)));
		else todo.push(u);
	}

	const freeAt = new Map(printers.map((p) => [p.id, Math.max(now, p.busyUntil ?? now)]));
	const retired = new Set<string>();
	const groups = new Map<string, Placed[]>();
	const left = new Set(todo.map(uidOf));
	// ---- manual moves: a unit with `pinAfter` waits until the unit it follows is placed
	const selfId = opts.selfBuildId ?? '';
	const refUid = (r: UnitRef) => `${r.buildId}\u0001${r.unitKey}`;
	const canonOf = (u: PlanUnit) => `${u.buildId ?? selfId}\u0001${u.key}`;
	const byCanon = new Map(todo.map((u) => [canonOf(u), uidOf(u)]));
	let ungate = false;
	const gated = (u: PlanUnit): boolean => {
		if (ungate || !u.pinAfter) return false;
		const a = byCanon.get(refUid(u.pinAfter));
		return a !== undefined && a !== uidOf(u) && left.has(a);
	};
	const manualOn = (u: PlanUnit, id: string) => u.pinPos != null && u.pinned === id;
	// ---- printer preferences
	const matchCache = new Map<string, PrefMatch[]>();
	const matchOn = (u: PlanUnit, q: PlannerPrinter): PrefMatch[] => {
		if (!q.prefer) return [];
		const k = `${uidOf(u)}\u0002${q.id}`;
		let m = matchCache.get(k);
		if (!m) matchCache.set(k, (m = unitPrefMatches(u, q.prefer)));
		return m;
	};
	/** Mutex groups are per build. */
	const groupKey = (u: PlanUnit, g: string) => (u.buildId ? `${u.buildId}\u0001${g}` : g);
	// ---- filament: the running total of grams left per stock key (unknown keys are left out)
	const remaining = new Map<string, number>();
	for (const [k, g] of Object.entries(opts.stock ?? {}))
		if (typeof g === 'number' && Number.isFinite(g)) remaining.set(k, g);
	const gramsFor = (f: UnitFilament, printerId: string) => f.gramsOn?.[printerId] ?? f.grams;
	/** The first filament `u` would run short of when printed on `printerId`, with what is left and what it needs. */
	const shortOn = (u: PlanUnit, printerId: string) => {
		if (!remaining.size || !u.filaments?.length) return null;
		const need = new Map<string, { f: UnitFilament; g: number }>();
		for (const f of u.filaments) {
			const g = gramsFor(f, printerId);
			if (!(g > 0) || !remaining.has(f.key)) continue;
			const cur = need.get(f.key);
			need.set(f.key, { f: cur?.f ?? f, g: (cur?.g ?? 0) + g });
		}
		const short = [...need]
			.filter(([k, n]) => n.g > remaining.get(k)! + 1e-6)
			.map(([k, n]) => ({ f: n.f, left: remaining.get(k)!, need: n.g }));
		return short.length ? { ...short[0], also: short.slice(1).map((x) => x.f.name) } : null;
	};
	const eligibleOn = (u: PlanUnit, id: string) =>
		!!u.secondsOn[id] && (!u.pinned || u.pinned === id) && !shortOn(u, id);
	let projected: number | null = null;
	for (const p of printers)
		if (p.busyUntil != null && p.busyUntil > now) projected = Math.max(projected ?? 0, p.busyUntil);

	/** First start >= t at which `u` (seconds `sec`) overlaps nothing in its mutex groups, snapped to attended time. */
	const mutexFreeStart = (u: PlanUnit, p: PlannerPrinter, t: number, sec: number): number => {
		let s = Math.max(t, u.notBefore ?? 0);
		for (let guard = 0; guard < 500; guard++) {
			s = firstAttended(p.attend, s);
			if (!Number.isFinite(s)) return Infinity;
			let moved = false;
			for (const g of u.mutex)
				for (const o of groups.get(groupKey(u, g)) ?? [])
					if (s < o.end && s + sec * 1000 > o.start) {
						s = o.end;
						moved = true;
					}
			if (!moved) return s;
		}
		return Infinity;
	};

	// A printer that would rather leave its units to a printer that finishes them sooner sits out until
	// something is placed (earliest-finish rule: a plate is not parked on a slow printer just because it is free).
	const sitOut = new Set<string>();
	let allowDefer = true;

	/**
	 * Another printer that prefers `u` (and `p` does not) could finish it no more than PREFER_SLACK_MS after
	 * `finish`: leave the plate to that printer.
	 */
	const prefersElsewhere = (u: PlanUnit, p: PlannerPrinter, finish: number): boolean => {
		if (matchOn(u, p).length) return false;
		return printers.some((q) => {
			if (q.id === p.id || retired.has(q.id) || !eligibleOn(u, q.id) || !matchOn(u, q).length)
				return false;
			const secQ = u.secondsOn[q.id].seconds;
			const sQ = mutexFreeStart(u, q, freeAt.get(q.id)!, secQ);
			return sQ < horizonEnd && sQ + secQ * 1000 <= finish + PREFER_SLACK_MS;
		});
	};

	/**
	 * Another printer (not retired, within the horizon) could finish `u` at least 5 minutes before `finish`;
	 * when `p` prefers `u` and that printer does not, it must be PREFER_SLACK_MS sooner.
	 */
	const finishesSoonerElsewhere = (u: PlanUnit, p: PlannerPrinter, finish: number): boolean =>
		printers.some((q) => {
			if (q.id === p.id || retired.has(q.id) || !eligibleOn(u, q.id)) return false;
			const secQ = u.secondsOn[q.id].seconds;
			const sQ = mutexFreeStart(u, q, freeAt.get(q.id)!, secQ);
			const margin = matchOn(u, p).length && !matchOn(u, q).length ? PREFER_SLACK_MS : 300_000;
			return sQ < horizonEnd && sQ + secQ * 1000 + margin <= finish;
		});

	for (let guard = 0; guard < 20000 && left.size; guard++) {
		// A unit that would run a filament out on every printer it could go to waits for filament; totals only
		// fall, so it will not fit later either.
		if (remaining.size)
			for (const u of todo) {
				if (!left.has(uidOf(u))) continue;
				const ids = Object.keys(u.secondsOn).filter(
					(id) => byId.has(id) && (!u.pinned || u.pinned === id)
				);
				const shorts = ids.map((id) => shortOn(u, id));
				if (!ids.length || shorts.some((x) => !x)) continue;
				const s0 = shorts[0]!;
				stockWaits.push({
					key: s0.f.key,
					need: s0.need,
					w: { ...wait(u, s0.f, 'stock', '', s0.also), needG: s0.need }
				});
				left.delete(uidOf(u));
			}
		if (!left.size) break;
		// the live printer with the earliest next start that still has something it could print
		let best: { p: PlannerPrinter; start: number } | null = null;
		for (const p of printers) {
			if (retired.has(p.id) || sitOut.has(p.id)) continue;
			if (!todo.some((u) => left.has(uidOf(u)) && !gated(u) && eligibleOn(u, p.id))) continue;
			const start = firstAttended(p.attend, freeAt.get(p.id)!);
			if (!Number.isFinite(start) || start >= horizonEnd) {
				retired.add(p.id);
				continue;
			}
			if (
				!best ||
				start < best.start ||
				(start === best.start && idx.get(p.id)! < idx.get(best.p.id)!)
			)
				best = { p, start };
		}
		if (!best) {
			// Nothing can start: release anchors that never resolve (a cycle, a unit past the horizon).
			if (!ungate && todo.some((u) => left.has(uidOf(u)) && gated(u))) {
				ungate = true;
				sitOut.clear();
				continue;
			}
			if (!sitOut.size) break;
			sitOut.clear();
			allowDefer = false;
			continue;
		}
		const { p, start } = best;

		const cands = todo.filter((u) => left.has(uidOf(u)) && !gated(u) && eligibleOn(u, p.id));
		const open: { u: PlanUnit; sec: number; score: number }[] = [];
		let nextFree = Infinity;
		let deferred = false;
		/** Release times of units that wait on a mutex group, by build priority (for the hold-back below). */
		const waiting: { prio: number; at: number }[] = [];
		for (const u of cands) {
			const sec = u.secondsOn[p.id].seconds;
			const s = mutexFreeStart(u, p, start, sec);
			if (s === start) {
				const fin = start + sec * 1000;
				if (
					allowDefer &&
					!manualOn(u, p.id) &&
					(finishesSoonerElsewhere(u, p, fin) || prefersElsewhere(u, p, fin))
				) {
					deferred = true;
					continue;
				}
				const end = start + sec * 1000 + p.changeoverSec * 1000;
				const next = firstAttended(p.attend, end);
				const idle = Number.isFinite(next) ? next - end : BIG;
				const fastest = Math.min(
					...Object.entries(u.secondsOn)
						.filter(([id]) => byId.has(id) && eligibleOn(u, id))
						.map(([, v]) => v.seconds)
				);
				const bonus = matchOn(u, p).length ? PREFER_SLACK_MS : 0;
				open.push({ u, sec, score: idle + (sec - fastest) * 1000 - bonus });
			} else {
				nextFree = Math.min(nextFree, s);
				waiting.push({ prio: prio(u), at: s });
			}
		}
		// A lower-priority unit is not started when it would keep a higher-priority unit (waiting on a mutex
		// group) from starting here when it frees up.
		if (waiting.length && open.length) {
			const kept = open.filter(
				(o) =>
					manualOn(o.u, p.id) ||
					!waiting.some(
						(w) =>
							w.prio < prio(o.u) &&
							w.at - start <= GAP_FILL_MS &&
							start + (o.sec + p.changeoverSec) * 1000 > w.at
					)
			);
			open.length = 0;
			open.push(...kept);
		}
		if (!open.length && deferred) {
			sitOut.add(p.id);
			continue;
		}
		if (!open.length) {
			// every candidate waits on a mutex group (or a busy plate): this printer waits for the earliest release
			if (!Number.isFinite(nextFree)) retired.add(p.id);
			else freeAt.set(p.id, nextFree);
			continue;
		}
		open.sort(
			(a, b) =>
				(a.u.reprintAt ?? Infinity) - (b.u.reprintAt ?? Infinity) ||
				(a.u.reprintAt != null && b.u.reprintAt != null ? prio(a.u) - prio(b.u) : 0) ||
				a.score - b.score ||
				b.sec - a.sec ||
				Number(b.u.pinned === p.id) - Number(a.u.pinned === p.id) ||
				a.u.plate - b.u.plate ||
				a.u.order - b.u.order ||
				(uidOf(a.u) < uidOf(b.u) ? -1 : 1)
		);
		// Highest-priority build first; a later build's best unit takes the slot only when it wastes
		// more than GAP_FILL_MS less idle time than what is chosen so far.
		let chosen = open[0];
		// A manual move wins over everything else: the smallest queue position first.
		const manual = open
			.filter((o) => manualOn(o.u, p.id))
			.sort(
				(a, b) =>
					a.u.pinPos! - b.u.pinPos! ||
					prio(a.u) - prio(b.u) ||
					a.u.order - b.u.order ||
					(uidOf(a.u) < uidOf(b.u) ? -1 : 1)
			);
		if (manual.length) chosen = manual[0];
		// a reprint (any build of the workspace) goes before every plate not yet started: `open` is sorted
		// reprints first, oldest failure first, then by build priority
		else if (chosen.u.reprintAt != null) chosen = open[0];
		else if (open.some((o) => prio(o.u) !== prio(open[0].u))) {
			const tiers = [...new Set(open.map((o) => prio(o.u)))].sort((a, b) => a - b);
			chosen = open.find((o) => prio(o.u) === tiers[0])!;
			for (const t of tiers.slice(1)) {
				const best = open.find((o) => prio(o.u) === t)!;
				if (chosen.score - best.score > GAP_FILL_MS) chosen = best;
			}
		}
		const { u, sec } = chosen;
		const end = start + sec * 1000;
		const free = end + p.changeoverSec * 1000;
		const here = matchOn(u, p);
		// A printer that prefers this plate but is not the one used (not for a pinned plate: it cannot move).
		let elsewhere: PlanRow['preferredElsewhere'];
		if (!here.length && !u.pinned)
			for (const q of printers) {
				if (q.id === p.id || retired.has(q.id) || !eligibleOn(u, q.id)) continue;
				const labels = matchOn(u, q).map((m) => m.label);
				if (!labels.length) continue;
				const at = mutexFreeStart(u, q, freeAt.get(q.id)!, u.secondsOn[q.id].seconds);
				if (Number.isFinite(at) && (!elsewhere || at < elsewhere.at))
					elsewhere = { printerId: q.id, name: q.name, at, labels };
			}
		const anchor = u.pinPos != null && u.pinAfter ? byCanon.get(refUid(u.pinAfter)) : undefined;
		const anchorUnit = anchor ? todo.find((x) => uidOf(x) === anchor) : undefined;
		lane.get(p.id)!.rows.push({
			unitKey: u.key,
			plate: u.plate,
			label: u.label,
			printerId: p.id,
			start,
			end,
			freeAt: free,
			reason: reasonFor(u, p, printers, end, free, now, {
				here: here.map((m) => m.label),
				elsewhere,
				after: anchorUnit?.label,
				manual: u.pinPos != null
			}),
			approx: u.secondsOn[p.id].approx,
			...(u.pinned === p.id ? { pinned: true } : {}),
			...(u.pinPos != null && u.pinned === p.id ? { manual: true, pinPos: u.pinPos } : {}),
			...(anchorUnit
				? {
						after: {
							...(anchorUnit.buildId ? { buildId: anchorUnit.buildId } : {}),
							unitKey: anchorUnit.key,
							label: anchorUnit.label
						}
					}
				: {}),
			...(here.length ? { preferred: here.map((m) => m.label) } : {}),
			...(elsewhere ? { preferredElsewhere: elsewhere } : {}),
			...(u.buildId ? { buildId: u.buildId, buildName: u.buildName } : {})
		});
		for (const f of u.filaments ?? []) {
			const g = gramsFor(f, p.id);
			if (g > 0 && remaining.has(f.key)) remaining.set(f.key, remaining.get(f.key)! - g);
		}
		for (const g of u.mutex) {
			const gk = groupKey(u, g);
			if (!groups.has(gk)) groups.set(gk, []);
			groups.get(gk)!.push({ start, end });
		}
		freeAt.set(p.id, free);
		left.delete(uidOf(u));
		sitOut.clear();
		allowDefer = true;
		projected = Math.max(projected ?? 0, end);
	}

	for (const x of stockWaits)
		waitFil.push({
			...x.w,
			leftG: Math.max(0, remaining.get(x.key) ?? 0),
			reason: stockReason(x.w.filament, remaining.get(x.key) ?? 0, x.need)
		});
	for (const u of todo)
		if (left.has(uidOf(u))) beyond.push(miss(u, 'Starts after the safety cap.'));
	const days = Math.round((opts.horizonMs ?? DEFAULT_HORIZON_MS) / 86400_000);
	for (const b of beyond) b.reason = `Too far out: would start more than ${days} days from now.`;

	return {
		lanes,
		unplaced,
		beyondHorizon: beyond,
		waiting: waitFil.sort((a, b) => a.plate - b.plate || (a.unitKey < b.unitKey ? -1 : 1)),
		projectedFinish: projected,
		complete: !unplaced.length && !beyond.length
	};
}

/**
 * Where each plate sits in the plan: its printer and its position among that printer's rows (0 = next), by the
 * plate's earliest row. `buildId` is '' for the build the plan is for. The one reading of "what is next on a
 * printer" that the chapter page card, the Print tab's Next up line and the Plan all share.
 */
export function plannedRanks(
	plan: PlanResult
): { buildId: string; plate: number; printerId: string; rank: number }[] {
	const first = new Map<
		string,
		{ start: number; buildId: string; plate: number; printerId: string; rank: number }
	>();
	for (const l of plan.lanes)
		l.rows.forEach((r, rank) => {
			const k = `${r.buildId ?? ''}\u0001${r.plate}`;
			const cur = first.get(k);
			if (cur && cur.start <= r.start) return;
			first.set(k, {
				start: r.start,
				buildId: r.buildId ?? '',
				plate: r.plate,
				printerId: l.printerId,
				rank
			});
		});
	return [...first.values()].map((x) => ({
		buildId: x.buildId,
		plate: x.plate,
		printerId: x.printerId,
		rank: x.rank
	}));
}

const grams = (g: number) => `${Math.round(Math.max(0, g))} g`;
/** "Galaxy Black: 120 g left, this plate needs 340 g". */
export const stockReason = (name: string, left: number, need: number): string =>
	`${name}: ${grams(left)} left, this plate needs ${grams(need)}`;

function noPrinterReason(u: PlanUnit, printers: readonly PlannerPrinter[]): string {
	if (!printers.length) return 'No printers to plan on.';
	const why = printers.map((p) => u.ineligible[p.id]).filter(Boolean);
	if (!why.length) return 'No printer can print it.';
	if (printers.length === 1) return `${printers[0].name}: ${why[0]}.`;
	return `No printer can print it. ${printers.map((p) => `${p.name}: ${u.ineligible[p.id] ?? 'no time known'}`).join('; ')}.`;
}

function duration(sec: number): string {
	const m = Math.round(sec / 60);
	if (m < 60) return `${m} min`;
	return `${(sec / 3600).toFixed(1)} h`;
}

/** The one line shown beside a placed row. */
function reasonFor(
	u: PlanUnit,
	p: PlannerPrinter,
	printers: readonly PlannerPrinter[],
	end: number,
	free: number,
	now: number,
	extra: {
		here: string[];
		elsewhere?: PlanRow['preferredElsewhere'];
		after?: string;
		manual: boolean;
	}
): string {
	const tz = p.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	const show = (ms: number) =>
		p.locale ? clockTime(ms, { timeZone: tz, locale: p.locale }) : clockIn(ms, tz);
	const dayName = (ms: number) =>
		p.locale ? weekdayShort(ms, { timeZone: tz, locale: p.locale }) : weekdayIn(ms, tz);
	const done = show(end);
	let fit: string;
	if (!p.attend.length) {
		fit = `back to back: done ${done}`;
	} else {
		const next = firstAttended(p.attend, free);
		const attendedEnd = firstAttended(p.attend, end) === end;
		if (attendedEnd) {
			const h = Number(clockIn(end, tz).slice(0, 2));
			const part = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
			const sameDay = dayKeyIn(end, tz) === dayKeyIn(now, tz);
			fit = `fits ${sameDay ? `this ${part}` : `${dayName(end)} ${part}`}: done ${done}`;
		} else if (Number.isFinite(next)) {
			const idleH = (next - free) / 3600_000;
			const back = show(next);
			fit =
				idleH <= 2
					? `fills the night: ends ${done}, you're back at ${back}`
					: `waits for you: ends ${done}, you're back at ${back} (${idleH.toFixed(1)} h idle)`;
		} else fit = `ends ${done}, no attended time left in the plan`;
	}
	const bits: string[] = [];
	if (u.pinned === p.id)
		bits.push(
			extra.manual
				? `moved by hand to ${p.name}: ${extra.after ? `after ${extra.after}` : 'next'}`
				: `pinned to ${p.name}`
		);
	else if (extra.here.length) bits.push(`on ${p.name}: preferred for ${listLabels(extra.here)}`);
	else if (extra.elsewhere) {
		const e = extra.elsewhere;
		const same = dayKeyIn(e.at, tz) === dayKeyIn(now, tz);
		bits.push(
			`on ${p.name}: ${e.name} preferred but busy until ${same ? '' : `${dayName(e.at)} `}${show(e.at)}`
		);
	}
	bits.push(fit);
	const mine = u.secondsOn[p.id].seconds;
	const others = Object.entries(u.secondsOn)
		.filter(([id]) => id !== p.id && byIdHas(printers, id) && (!u.pinned || u.pinned === p.id))
		.sort((a, b) => a[1].seconds - b[1].seconds);
	if (others.length && !u.pinned) {
		const [oid, o] = others[0];
		const diff = o.seconds - mine;
		if (diff >= 300 && diff >= 0.1 * o.seconds) {
			const other = printers.find((x) => x.id === oid)!;
			bits.push(`${p.name} is ${duration(diff)} faster than ${other.name}`);
		}
	}
	if (u.caveats?.[p.id]) bits.push(u.caveats[p.id]);
	return bits.join(' · ');
}

const byIdHas = (printers: readonly PlannerPrinter[], id: string) =>
	printers.some((p) => p.id === id);
