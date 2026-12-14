/**
 * Print planner: manual moves (docs/dev/plans/print-planner.md; semantics in the header of planner.ts,
 * "Manual moves"). Pure and shared by the server (which refuses) and the client (which asks first):
 *
 * - `validateMove`: may these units go to this printer? Hard issues refuse the move (the printer cannot print
 *   it); soft issues are warnings the maker confirms (`confirm: true` on the API).
 * - `moveTarget` / `anchorAtPosition`: turn "position N on printer P" into what is stored (`MoveTarget`:
 *   the printer and the unit to print after; none = next).
 * - `swapTargets`: the two targets of a swap (each plate takes the other's printer and place).
 * - `suggestSwaps`: plates that use the same main filament colour and a similar duration, closest first.
 */
import {
	type FilamentHold,
	type IneligibleKind,
	type PlanResult,
	type PlanRow,
	type PlanUnit,
	type PlannerPrinter,
	type UnitFilament,
	type UnitRef
} from './planner.ts';
import {
	colorDistance,
	describePrefs,
	hasPrefs,
	listLabels,
	materialKey,
	unitPrefMatches
} from './printer-prefs.ts';

// ---- move targets ------------------------------------------------------------------------------

/** What a manual move stores: the printer and the unit it prints after (null = next on that printer). */
export interface MoveTarget {
	printerId: string;
	after: UnitRef | null;
}

/** A plate of a build. `buildId` absent = the build the plan is for (pass `selfBuildId` where asked). */
export interface PlateRef {
	buildId?: string;
	plate: number;
}

const rowBuild = (r: { buildId?: string }, selfBuildId: string | undefined) =>
	r.buildId ?? selfBuildId ?? '';
const isPlate = (r: PlanRow, p: PlateRef, selfBuildId: string | undefined) =>
	r.plate === p.plate && rowBuild(r, selfBuildId) === (p.buildId ?? selfBuildId ?? '');

/** The reference to a plan row's unit. Needs `selfBuildId` for rows of the build the plan is for. */
export function rowRef(row: Pick<PlanRow, 'buildId' | 'unitKey'>, selfBuildId?: string): UnitRef {
	return { buildId: rowBuild(row, selfBuildId), unitKey: row.unitKey };
}

/**
 * The anchor for "position `position` on this printer" (0 = next): the row at `position - 1` of the
 * printer's lane, counting without the plate being moved. Beyond the end it is the last row.
 * `rows` are one lane's rows in time order (`PlanLane.rows` of the SHARED plan, every build's).
 */
export function anchorAtPosition(
	rows: readonly PlanRow[],
	position: number,
	moving: PlateRef,
	selfBuildId?: string
): UnitRef | null {
	const others = rows.filter((r) => !isPlate(r, moving, selfBuildId));
	const k = Math.min(Math.max(0, Math.floor(position)), others.length);
	return k === 0 ? null : rowRef(others[k - 1], selfBuildId);
}

/** `{ printerId, after }` for "move `moving` to position `position` on `printerId`" (0 = next). */
export function moveTarget(
	plan: PlanResult,
	printerId: string,
	position: number,
	moving: PlateRef,
	selfBuildId?: string
): MoveTarget {
	const lane = plan.lanes.find((l) => l.printerId === printerId);
	return { printerId, after: anchorAtPosition(lane?.rows ?? [], position, moving, selfBuildId) };
}

// ---- validation --------------------------------------------------------------------------------

export type MoveIssueCode =
	| 'unknown-printer'
	| 'nothing-to-print'
	| IneligibleKind
	| 'cannot-print'
	| 'not-on-hand'
	| 'filament-short'
	| 'preferred-elsewhere'
	| 'outside-preferences'
	| 'unconfirmed';

export interface MoveIssue {
	severity: 'hard' | 'soft';
	code: MoveIssueCode;
	/** One sentence for the maker ("Garage Centauri does not print TPU."). */
	message: string;
}

export interface MoveCheck {
	/** No hard issue: the move may be made (after confirming when `soft` is not empty). */
	ok: boolean;
	/** Refusals: the move can never be made. */
	hard: MoveIssue[];
	/** Warnings the maker confirms (`confirm: true` on the API). */
	soft: MoveIssue[];
}

export interface MoveCheckInput {
	/** The plate's remaining units (every run); `PlanUnit.plate` equal, same build. */
	units: readonly PlanUnit[];
	printerId: string;
	/** Every printer of the plan, preferences included (`PlannerPrinter.prefer`). */
	printers: readonly PlannerPrinter[];
	/** Grams left by stock key and "not on hand" holds, as for `planPrints`. */
	stock?: Record<string, number | null>;
	holds?: Record<string, FilamentHold>;
	now: number;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * May `units` go to `printerId`? Hard (refused): the printer is not in the plan, no units left, or it cannot
 * print the plate (`ineligible` of the unit: no TPU, plate bigger than its bed, no time known, too few filament
 * slots). Soft (confirm): a filament marked not on hand or short, a printer whose preferences the plate misses,
 * a plate another printer prefers, an unconfirmed bed size or TPU.
 */
export function validateMove(input: MoveCheckInput): MoveCheck {
	const hard: MoveIssue[] = [];
	const soft: MoveIssue[] = [];
	const printer = input.printers.find((p) => p.id === input.printerId);
	const out = (): MoveCheck => ({ ok: !hard.length, hard, soft });
	if (!printer) {
		hard.push({
			severity: 'hard',
			code: 'unknown-printer',
			message:
				'That printer is not available for planning (not in this workspace, or switched off).'
		});
		return out();
	}
	if (!input.units.length) {
		hard.push({
			severity: 'hard',
			code: 'nothing-to-print',
			message: 'This plate has nothing left to print.'
		});
		return out();
	}
	const seen = new Set<string>();
	const add = (i: MoveIssue) => {
		const k = `${i.code}|${i.message}`;
		if (!seen.has(k)) {
			seen.add(k);
			(i.severity === 'hard' ? hard : soft).push(i);
		}
	};
	for (const u of input.units) {
		if (!u.secondsOn[printer.id]) {
			const why = u.ineligible[printer.id];
			add({
				severity: 'hard',
				code: u.ineligibleKind?.[printer.id] ?? 'cannot-print',
				message: `${printer.name} cannot print this: ${why ?? 'no time known'}.`
			});
			continue;
		}
		const cav = u.caveats?.[printer.id];
		if (cav) add({ severity: 'soft', code: 'unconfirmed', message: `${printer.name}: ${cav}.` });
		for (const f of u.filaments ?? []) {
			const h = input.holds?.[f.key];
			if (h && (h.until == null || h.until > input.now))
				add({
					severity: 'soft',
					code: 'not-on-hand',
					message: `${f.name} is marked not on hand${h.until == null ? '' : ' for now'}.`
				});
			const left = input.stock?.[f.key];
			const need = f.gramsOn?.[printer.id] ?? f.grams;
			if (typeof left === 'number' && need > 0 && need > left + 1e-6)
				add({
					severity: 'soft',
					code: 'filament-short',
					message: `${f.name}: ${Math.round(Math.max(0, left))} g left, this plate needs ${Math.round(need)} g.`
				});
		}
	}
	// Preferences are judged on the first unit (every run of a plate prints the same things).
	const u0 = input.units[0];
	const here = unitPrefMatches(u0, printer.prefer);
	if (hasPrefs(printer.prefer) && !here.length)
		add({
			severity: 'soft',
			code: 'outside-preferences',
			message: `${printer.name} is set to prefer ${describePrefs(printer.prefer)}; this plate is none of those.`
		});
	if (!here.length)
		for (const q of input.printers) {
			if (q.id === printer.id) continue;
			const m = unitPrefMatches(u0, q.prefer);
			if (m.length && u0.secondsOn[q.id])
				add({
					severity: 'soft',
					code: 'preferred-elsewhere',
					message: `${q.name} is preferred for ${listLabels(m.map((x) => x.label))}.`
				});
		}
	return out();
}

/** Hard issues as one sentence for an error message. */
export const issueText = (issues: readonly MoveIssue[]): string =>
	cap(issues.map((i) => i.message).join(' '));

// ---- swaps -------------------------------------------------------------------------------------

interface Slot {
	printerId: string;
	printerName: string;
	/** The printer's lane, rows in time order. */
	rows: PlanRow[];
	/** Index of the plate's first (earliest) row in that lane. */
	first: number;
}

/** Where a plate starts in the plan: the lane holding its earliest row. */
function slotOf(plan: PlanResult, p: PlateRef, selfBuildId: string | undefined): Slot | null {
	let best: Slot | null = null;
	for (const l of plan.lanes) {
		const first = l.rows.findIndex((r) => isPlate(r, p, selfBuildId));
		if (first >= 0 && (!best || l.rows[first].start < best.rows[best.first].start))
			best = { printerId: l.printerId, printerName: l.name, rows: l.rows, first };
	}
	return best;
}

const samePlate = (a: PlateRef, b: PlateRef, selfBuildId: string | undefined) =>
	a.plate === b.plate && (a.buildId ?? selfBuildId ?? '') === (b.buildId ?? selfBuildId ?? '');

/**
 * The two targets of a swap: each plate takes the other's printer and place (after the row that was before
 * the other's first row, or "next"). When that row is the other swapped plate, it becomes the plate's own twin
 * (its last row), so plates that sit next to each other swap cleanly. null when either plate is not in the plan
 * or both are the same plate.
 */
export function swapTargets(
	plan: PlanResult,
	a: PlateRef,
	b: PlateRef,
	selfBuildId?: string
): { a: MoveTarget; b: MoveTarget } | null {
	if (samePlate(a, b, selfBuildId)) return null;
	const sa = slotOf(plan, a, selfBuildId);
	const sb = slotOf(plan, b, selfBuildId);
	if (!sa || !sb) return null;
	const lastRow = (p: PlateRef): PlanRow =>
		plan.lanes
			.flatMap((l) => l.rows)
			.filter((r) => isPlate(r, p, selfBuildId))
			.sort((x, y) => y.start - x.start)[0];
	const aLast = lastRow(a);
	const bLast = lastRow(b);
	/** The unit before `slot`'s plate; a row of `other` is exchanged for `twin` (the plate that now sits there). */
	const before = (slot: Slot, other: PlateRef, twin: PlanRow): UnitRef | null => {
		const prev = slot.rows[slot.first - 1];
		if (!prev) return null;
		return rowRef(isPlate(prev, other, selfBuildId) ? twin : prev, selfBuildId);
	};
	return {
		// a takes b's place; if a was right before b, it now sits after b's last row
		a: { printerId: sb.printerId, after: before(sb, a, bLast) },
		b: { printerId: sa.printerId, after: before(sa, b, aLast) }
	};
}

/** The filament that makes most of a unit's weight (the first on a tie); null when none is known. */
export function mainFilament(u: Pick<PlanUnit, 'filaments'>): UnitFilament | null {
	let best: UnitFilament | null = null;
	for (const f of u.filaments ?? []) if (!best || f.grams > best.grams) best = f;
	return best;
}

/** RGB distance up to which two main colours count as the same for a swap (tighter than preferences). */
export const SAME_COLOR = 12;

/** The same main filament colour: the same stock slot, or the same material family in a near-identical colour. */
export function sameMainColor(a: UnitFilament | null, b: UnitFilament | null): boolean {
	if (!a || !b) return false;
	if (a.key === b.key) return true;
	if (!a.hex || !b.hex) return false;
	return (
		colorDistance(a.hex, b.hex) <= SAME_COLOR && materialKey(a.material) === materialKey(b.material)
	);
}

/** Durations count as similar within 35 % of the longer one, but never tighter than 30 minutes. */
export const SIMILAR_RATIO = 0.35;
export const SIMILAR_MIN_SEC = 30 * 60;
export const similarDuration = (aSec: number, bSec: number): boolean =>
	Math.abs(aSec - bSec) <= Math.max(SIMILAR_MIN_SEC, SIMILAR_RATIO * Math.max(aSec, bSec));

export interface SwapSuggestion {
	buildId?: string;
	buildName?: string;
	plate: number;
	/** The plate's first row in the plan. */
	unitKey: string;
	label: string;
	printerId: string;
	printerName: string;
	start: number;
	end: number;
	/** This plate's first run, seconds on the printer it is planned on. */
	durationSec: number;
	/** `durationSec` minus the target's: negative = shorter (swapping them frees the printer sooner). */
	diffSec: number;
	/** The shared main colour. */
	color: { name: string; hex: string | null };
	/** What swapping needs confirming (no hard issues: those candidates are left out). */
	soft: MoveIssue[];
}

export interface SuggestSwapsOpts {
	/** Every printer of the plan, preferences included. */
	printers: readonly PlannerPrinter[];
	stock?: Record<string, number | null>;
	holds?: Record<string, FilamentHold>;
	now: number;
	selfBuildId?: string;
	/** Default 8. */
	limit?: number;
}

/**
 * Plates to swap `target` with: placed in the plan on any printer, the same main filament colour (so the
 * loaded filament stays), a similar duration (`similarDuration`) and printable on each other's printer
 * (`validateMove`, no hard issue). Closest duration first, then earliest start. `plan` and `units` are the
 * SHARED plan (every build); `target` and the result name plates by `buildId` (absent = the build the plan is for).
 */
export function suggestSwaps(
	plan: PlanResult,
	units: readonly PlanUnit[],
	target: PlateRef,
	opts: SuggestSwapsOpts
): SwapSuggestion[] {
	const self = opts.selfBuildId;
	const unitsOf = (p: PlateRef) => units.filter((u) => samePlate(u, p, self));
	const ts = slotOf(plan, target, self);
	const tu = unitsOf(target);
	const tcolor = tu.length ? mainFilament(tu[0]) : null;
	if (!ts || !tcolor) return [];
	const trow = ts.rows[ts.first];
	const tdur = (trow.end - trow.start) / 1000;
	const ctx = { printers: opts.printers, stock: opts.stock, holds: opts.holds, now: opts.now };
	// each other plate once, at its earliest row
	const firsts = new Map<string, { row: PlanRow; lane: string; laneName: string }>();
	for (const l of plan.lanes)
		for (const r of l.rows) {
			if (isPlate(r, target, self)) continue;
			const id = `${rowBuild(r, self)}\u0001${r.plate}`;
			const cur = firsts.get(id);
			if (!cur || r.start < cur.row.start)
				firsts.set(id, { row: r, lane: l.printerId, laneName: l.name });
		}
	const out: SwapSuggestion[] = [];
	for (const { row: r, lane, laneName } of firsts.values()) {
		const cu = unitsOf({ buildId: r.buildId, plate: r.plate });
		const ccolor = cu.length ? mainFilament(cu[0]) : null;
		const dur = (r.end - r.start) / 1000;
		if (!ccolor || !sameMainColor(tcolor, ccolor) || !similarDuration(tdur, dur)) continue;
		const toThere = validateMove({ units: tu, printerId: lane, ...ctx });
		const toHere = validateMove({ units: cu, printerId: ts.printerId, ...ctx });
		if (!toThere.ok || !toHere.ok) continue;
		out.push({
			...(r.buildId ? { buildId: r.buildId, buildName: r.buildName } : {}),
			plate: r.plate,
			unitKey: r.unitKey,
			label: r.label,
			printerId: lane,
			printerName: laneName,
			start: r.start,
			end: r.end,
			durationSec: dur,
			diffSec: dur - tdur,
			color: { name: ccolor.name, hex: ccolor.hex ?? null },
			soft: [...toThere.soft, ...toHere.soft].filter(
				(x, i, a) => a.findIndex((y) => y.code === x.code && y.message === x.message) === i
			)
		});
	}
	return out
		.sort(
			(x, y) =>
				Math.abs(x.diffSec) - Math.abs(y.diffSec) ||
				x.start - y.start ||
				(x.label < y.label ? -1 : x.label > y.label ? 1 : 0)
		)
		.slice(0, opts.limit ?? 8);
}
