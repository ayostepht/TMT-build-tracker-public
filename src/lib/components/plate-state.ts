import { betweenRuns, platePartProgress } from '#lib/domain/index.ts';
import type { BuildView, Plate } from '#lib/domain/types.ts';

/**
 * The plate's status in one word: Printing wins; Reprint shows while a part awaits one; "Partly
 * printed" once some parts are Printed (or between the runs of a multi-run plate). `scope` narrows it
 * to some of the plate's parts (a plate that prints one part per run). A part split over plates reads
 * this plate's own status (its pieces on this plate). Shared by the plate control and the Print tab's
 * plate heading so the word and the actions always agree.
 */
export function plateStatusWord(
	view: BuildView,
	plate: Plate,
	scope: string[] = plate.parts
): string {
	const status = (s: string) =>
		platePartProgress(view, plate.number, s)?.status ?? view.state[s]?.status ?? 'To print';
	const sts = scope.map(status);
	if (!sts.length) return 'To print';
	const between = scope.filter((s) => betweenRuns(view, s));
	if (scope.some((s) => status(s) === 'Printing' && !between.includes(s))) return 'Printing';
	if (sts.every((x) => x === 'Printed')) return 'Printed';
	if (sts.includes('Reprint')) return 'Reprint';
	return sts.includes('Printed') || between.length ? 'Partly printed' : 'To print';
}

/** The `.ds-state` tone modifier for a status word. */
export function stateTone(status: string): string {
	return status === 'Printing'
		? 'ds-state--run'
		: status === 'Printed'
			? 'ds-state--ok'
			: status === 'Reprint'
				? 'ds-state--bad'
				: status === 'Partly printed'
					? 'ds-state--warn'
					: 'ds-state--todo';
}
