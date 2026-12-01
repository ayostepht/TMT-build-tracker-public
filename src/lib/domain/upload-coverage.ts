/**
 * How much of a sliced file's time a plate upload keeps. "Use these plates" takes only the plates that
 * have at least one object matched to a part (plates without one are skipped), and a plate whose parts are
 * all on a variant option that is not in use is left out of the build's plates and totals. So the build's
 * "Printing time" can be far below the slicer's own total for the whole file; the review screen says so
 * with these numbers. Pure: no DB, no Svelte.
 */
import { fmtH } from './format.ts';

export type PlateUse = 'used' | 'skipped' | 'hidden';

export interface CoveragePlate {
	index: number;
	/** The plate's slicer time (once, as the slicer's own total counts it); null when the file has none. */
	estSeconds: number | null;
	use: PlateUse;
	/** The plate goes to one of the build's custom parts: it counts as used like any matched plate. */
	custom?: boolean;
}

export interface UploadCoverage {
	plates: number;
	totalSec: number;
	/** `custom`: how many of the used plates belong to a custom part. */
	used: { count: number; sec: number; custom: number };
	/** No object of the plate is matched to a part. */
	skipped: { plates: number[]; sec: number };
	/** Every matched part is on an option that is not in use (they come back when the option is chosen). */
	hidden: { plates: number[]; sec: number };
	/** Something is left out, so the build's total will be lower than the file's. */
	lossy: boolean;
}

export function uploadCoverage(plates: CoveragePlate[]): UploadCoverage {
	const sum = (use: PlateUse) =>
		plates.filter((p) => p.use === use).reduce((a, p) => a + (p.estSeconds ?? 0), 0);
	const nums = (use: PlateUse) => plates.filter((p) => p.use === use).map((p) => p.index);
	const skipped = nums('skipped');
	const hidden = nums('hidden');
	return {
		plates: plates.length,
		totalSec: plates.reduce((a, p) => a + (p.estSeconds ?? 0), 0),
		used: {
			count: plates.filter((p) => p.use === 'used').length,
			sec: sum('used'),
			custom: plates.filter((p) => p.use === 'used' && p.custom).length
		},
		skipped: { plates: skipped, sec: sum('skipped') },
		hidden: { plates: hidden, sec: sum('hidden') },
		lossy: skipped.length > 0 || hidden.length > 0
	};
}

const list = (n: number[]) =>
	n.length > 6 ? `${n.slice(0, 6).join(', ')} and ${n.length - 6} more` : n.join(', ');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One sentence for the review screen and the done message; '' when nothing is left out. */
export function coverageText(c: UploadCoverage, done = false): string {
	if (!c.lossy) return '';
	const parts: string[] = [];
	if (c.skipped.plates.length)
		parts.push(
			`${plural(c.skipped.plates.length, 'plate')} with no matched part (${list(c.skipped.plates)}${c.skipped.sec ? `, ${fmtH(c.skipped.sec)}` : ''})${done ? (c.skipped.plates.length === 1 ? ' was' : ' were') : ' will be'} skipped`
		);
	if (c.hidden.plates.length)
		parts.push(
			`${plural(c.hidden.plates.length, 'plate')} of options that are not in use (${list(c.hidden.plates)}${c.hidden.sec ? `, ${fmtH(c.hidden.sec)}` : ''})${done ? (c.hidden.plates.length === 1 ? ' is not' : ' are not') : ' will not be'} listed`
		);
	const own = c.used.custom ? ` (${c.used.custom} for custom parts)` : '';
	const head = c.totalSec
		? `The file's ${plural(c.plates, 'plate')} add up to ${fmtH(c.totalSec)}; the build ${done ? 'counts' : 'will count'} ${plural(c.used.count, 'plate')}${own} and ${fmtH(c.used.sec)}.`
		: `The build ${done ? 'uses' : 'will use'} ${c.used.count} of the file's ${plural(c.plates, 'plate')}.`;
	return `${head} ${parts.join('; ')}.`.replace(/\s+/g, ' ');
}
