import type { MoveIssue, MoveTarget } from '#lib/domain/plan-move.ts';
import type { PrinterPrefs } from '#lib/domain/printer-prefs.ts';
import type { PrinterSchedule } from '#lib/domain/schedule-windows.ts';
import { ApiError, b, call } from './core.ts';

// ---- printer-aware plate planner

/** Set (or clear with null) the printer a build is planned for. */
export const setPrinter = (
	id: string,
	printer: import('#lib/domain/types.ts').BuildPrinter | null
) => call('PATCH', `${b(id)}/printer`, { printer });

/**
 * Pin plates to a workspace printer (`printerId` set; `pinned: false` or `printerId: null` takes the pin off).
 * Only pins are saved: a plate with no pin goes where the live plan puts it. Nothing is sent to a printer.
 */
export const assignPlanned = (id: string, plates: number[], printerId: string | null) =>
	call('PUT', `${b(id)}/plan/assign`, { plates, printerId });

/** Pin plates to a printer (the planner may not move them), or unpin with `pinned: false`. */
export const pinPlanned = (id: string, plates: number[], printerId: string, pinned = true) =>
	call('PUT', `${b(id)}/plan/assign`, { plates, printerId, pinned });

// ---- print planner: manual moves (pin and re-flow), see the header of domain/planner.ts

/** What the move/swap calls answer: the warnings the maker confirmed with `confirm: true` (empty without any). */
export interface MoveOutcome {
	warnings: MoveIssue[];
}

/**
 * Move a plate by hand: pin it to `printerId` and to its place in that printer's queue (`after` = the unit it
 * prints after, null = next; `moveTarget()` in domain/plan-move.ts turns "position N" into it). Editors and
 * owners. Refused with an `ApiError`: status 400 / code 'move-refused' (the printer cannot print it) or status
 * 409 / code 'move-needs-confirm' (warnings: ask, then call again with `confirm: true`); both carry
 * `error.body.issues` (`moveIssues(e)` reads them).
 */
export const movePlan = (id: string, move: { plate: number } & MoveTarget, confirm = false) =>
	call<MoveOutcome>('POST', `${b(id)}/plan/move`, {
		plate: move.plate,
		printerId: move.printerId,
		after: move.after,
		...(confirm ? { confirm: true } : {})
	});

/** Take the pin and manual place off plates: the live plan decides their printer again. */
export const unpinPlan = (id: string, plates: number[]) =>
	call('POST', `${b(id)}/plan/unpin`, { plates });

/**
 * Swap two plates (`b` may be a plate of another build of the workspace: `buildId`). `a` and `b` are each
 * plate's NEW printer and place; `swapTargets()` in domain/plan-move.ts makes them (each takes the other's).
 * Same errors and `confirm` as `movePlan`; a refusal changes nothing.
 */
export const swapPlan = (
	id: string,
	a: { plate: number } & MoveTarget,
	other: { buildId?: string; plate: number } & MoveTarget,
	confirm = false
) =>
	call<MoveOutcome>('POST', `${b(id)}/plan/swap`, {
		a,
		b: other,
		...(confirm ? { confirm: true } : {})
	});

/** The refusal or warnings of a failed move/swap call: `kind` 'refused' (hard) or 'confirm' (soft); null for any other error. */
export function moveIssues(
	e: unknown
): { kind: 'refused' | 'confirm'; issues: MoveIssue[] } | null {
	if (!(e instanceof ApiError) || (e.code !== 'move-refused' && e.code !== 'move-needs-confirm'))
		return null;
	const issues = Array.isArray(e.body.issues) ? (e.body.issues as MoveIssue[]) : [];
	return { kind: e.code === 'move-refused' ? 'refused' : 'confirm', issues };
}

/**
 * Save one printer's soft preferences ("prefer TPU on this one"); `null` or empty lists clear them. The hours,
 * overrides, slots and TPU of its schedule are not touched. `tz` (an IANA zone) is only needed for a printer
 * with no schedule yet. Editors and owners; answers `{ schedule, prefer }` as stored.
 */
export const putPrinterPrefs = (printerId: string, prefer: PrinterPrefs | null, tz?: string) =>
	call<{ schedule: PrinterSchedule | null; prefer: PrinterPrefs | null }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule/prefer`,
		{ prefer, ...(tz ? { tz } : {}) }
	);

/** Type a plate's time (seconds) and/or grams on one workspace printer; `seconds: null` clears it. Allowed while printing. */
export const setPrinterTime = (
	id: string,
	plate: number,
	printerId: string,
	figure: { seconds?: number | null; grams?: number | null }
) => call('PUT', `${b(id)}/plates/${plate}/printer-time`, { printerId, ...figure });

/** Arrange the build's plates for its printer; `confirm` answers the 409 `build-started` prompt (also converts plate logs). */
export const arrangePlates = (id: string, confirm = false) =>
	call<{
		plates: number;
		convertedRuns: number;
		warnings: import('#lib/domain/arrange.ts').ArrangeWarning[];
	}>('POST', `${b(id)}/plates/arrange`, { convertRuns: confirm, confirm });

export type ArrangementDto = import('#lib/domain/arrange.ts').ArrangementInfo;
export const getArrangement = (id: string) => call<ArrangementDto>('GET', `${b(id)}/arrangement`);
