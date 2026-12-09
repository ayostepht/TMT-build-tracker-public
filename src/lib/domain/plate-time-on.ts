/**
 * Print planner, Phase 2: a plate's time on a given printer (docs/dev/plans/print-planner.md 3, 5.8).
 * A figure for that printer (from a file sliced for it, or typed) wins; otherwise the plate's own time,
 * optionally scaled by a typed speed factor (then `approx`). Pure; no Node imports.
 */
import type { Plate } from './types.ts';

export interface PlateSecondsOn {
	seconds: number | null;
	/** 'file' / 'user': that printer's own figure; 'scaled': plate time x speed factor; 'plate': the plate's time as is. */
	source: 'file' | 'user' | 'scaled' | 'plate' | null;
	/** True when the figure is not that printer's own (scaled or the plate's time). */
	approx: boolean;
}

export function plateSecondsOn(
	plate: Pick<Plate, 'estSeconds' | 'printerFigures'>,
	printerId: string | null | undefined,
	opts: { speedFactor?: number } = {}
): PlateSecondsOn {
	const fig = printerId ? plate.printerFigures?.[printerId] : undefined;
	if (fig?.estSeconds && fig.estSeconds > 0)
		return { seconds: fig.estSeconds, source: fig.source, approx: false };
	if (!plate.estSeconds) return { seconds: null, source: null, approx: false };
	const k = opts.speedFactor;
	if (k && Number.isFinite(k) && k > 0 && k !== 1)
		return {
			seconds: Math.max(1, Math.round(plate.estSeconds * k)),
			source: 'scaled',
			approx: true
		};
	return { seconds: plate.estSeconds, source: 'plate', approx: !!printerId };
}

/**
 * The plate as shown for its planned printer: `estSeconds` (and its source) replaced by that printer's
 * own figure when it has one, else the plate unchanged. For display only; totals keep using the plate.
 */
export function plateForPlanned<
	T extends Pick<Plate, 'estSeconds' | 'printerFigures' | 'plannedPrinterId'> & {
		estSource?: Plate['estSource'];
	}
>(plate: T): T {
	const fig = plate.plannedPrinterId ? plate.printerFigures?.[plate.plannedPrinterId] : undefined;
	if (!fig?.estSeconds || fig.estSeconds <= 0 || fig.estSeconds === plate.estSeconds) return plate;
	return {
		...plate,
		estSeconds: fig.estSeconds,
		estSource: fig.source === 'user' ? 'manual' : 'slicer'
	};
}
