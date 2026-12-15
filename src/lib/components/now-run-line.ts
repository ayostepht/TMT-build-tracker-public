import { clockTime, fmt, fmtDur, fmtH, fmtHM } from '#lib/domain/index.ts';

/** One piece of the "Sent to printer" sentence: plain text, or `b` for the figure that carries the point. */
export type RunSeg = { t: string; b?: boolean };

export interface RunLineInput {
	startedAt: string | null;
	/** `Date.now()`-like clock the card ticks. */
	now: number;
	estSeconds: number | null;
	estSource: 'manual' | 'slicer' | 'learned' | 'template' | 'estimate' | null;
	/** The time estimate the pace adjusts: 1 when no pace applies. */
	paceRatio?: number;
	paced?: boolean;
	slicerGrams: number | null;
	gramsPerRun: number | null;
	gramsSource: 'user' | 'file' | 'slice' | 'bom' | 'none';
	gramsApprox: boolean;
	gramsUnknown: number;
	/** A subset of the plate is on the printer: its grams are a share, shown approximate. */
	subset: boolean;
	/** Locale for the clock and weekday (default: the viewer's); tests pin it. */
	locale?: string;
}

const clock = (d: Date, locale?: string) => clockTime(d.getTime(), { locale });

/** "22:13", with the weekday when it is not today. */
function when(at: Date, now: number, locale?: string): string {
	const same = at.toDateString() === new Date(now).toDateString();
	return (
		clock(at, locale) + (same ? '' : ' ' + at.toLocaleDateString(locale, { weekday: 'short' }))
	);
}

const TIME_SOURCE: Record<string, string> = {
	slicer: 'slicer',
	manual: 'your estimate',
	learned: 'from your slice',
	template: "template's profile",
	estimate: 'estimate'
};

/**
 * The Now printing card's "Sent to printer" step as one sentence in pieces:
 * "Started 22:13 · 45m in · done about 23:53 · slicer 1h 40m, ~460 g (kit)". Shows what is known; the
 * parts that are not known yet are left out (not started: "Not started · slicer 1h 40m, ~460 g (kit)").
 * Each inner array is one " · " separated item.
 */
export function runLineItems(i: RunLineInput): RunSeg[][] {
	const out: RunSeg[][] = [];
	const estMs = (i.estSeconds ?? 0) * 1000 * (i.paceRatio ?? 1);
	if (i.startedAt) {
		const at = new Date(i.startedAt);
		const elapsed = i.now - at.getTime();
		out.push([{ t: 'Started ' }, { t: when(at, i.now, i.locale), b: true }]);
		out.push([{ t: `${fmtDur(elapsed)} in` }]);
		if (estMs) {
			const left = estMs - elapsed;
			if (left > 0)
				out.push([
					{ t: 'done about ' },
					{ t: when(new Date(at.getTime() + estMs), i.now, i.locale), b: true },
					...(i.paced ? [{ t: ' at your pace' }] : [])
				]);
			else out.push([{ t: `past the ~${fmtH(estMs / 1000)} estimate` }]);
		}
	} else {
		out.push([{ t: 'Not started' }]);
	}
	// "slicer 1h 40m, ~460 g (kit)": where the time and the grams come from.
	const bits: string[] = [];
	if (i.estSeconds && i.estSource)
		bits.push(`${TIME_SOURCE[i.estSource] ?? 'estimate'} ${fmtHM(i.estSeconds)}`);
	if (i.slicerGrams) bits.push(`${fmt(i.slicerGrams)} g (slicer)`);
	else if (i.gramsPerRun) {
		const src =
			i.gramsSource === 'bom'
				? 'kit estimate'
				: i.gramsSource === 'user'
					? 'your entry'
					: i.gramsSource === 'slice'
						? 'your slice'
						: 'kit';
		const lead = i.gramsUnknown ? '≥ ' : i.gramsApprox || i.subset ? '~' : '';
		bits.push(`${lead}${fmt(i.gramsPerRun)} g (${src})`);
	}
	if (bits.length) out.push([{ t: bits.join(', ') }]);
	return out;
}

/** The items as plain text, for tests and accessible labels. */
export function runLineText(items: RunSeg[][]): string {
	return items.map((it) => it.map((s) => s.t).join('')).join(' · ');
}
