/**
 * How many identical pieces a "copies" part is in total (the tires: 16 for a chair). Pure.
 *
 * The count comes from the part's print geometry (`template_print_geometry`), whose `copies` means
 * different things by source:
 *
 * - the seed row (`source_note = 'seed'`): copies of the piece in ONE UNIT, the kit total (tires: 16);
 * - a row imported from the kit author's profile (kit pack, admin import): the copies seen on the
 *   busiest plate of that file, i.e. ONE PRINT (tires: 8 on the plate the author named "(PRINT X2)").
 *   The plate's "print N times" hint is not part of `copies`; an import may store it as the
 *   footprint's own `runs`, older rows do not, so the kit's own plate decides: the largest number of
 *   prints of a template plate (any layout) that holds only this part.
 *
 * A build plate's `runs` never enters: it is the maker's choice of prints, not the kit's total.
 */
export interface CopiesSource {
	/** `pieces[0].copies` of the part's single footprint piece. */
	copies: number;
	/** The row is the built-in seed footprint, not an import. */
	seed: boolean;
	/** The imported file's own "print N times" for the plate, when the row stored it. */
	runs?: number | null;
	/** Largest `runs` of a template plate that holds only this part (see above); 1 when none. */
	kitRuns?: number | null;
}

const whole = (n: number | null | undefined): number => {
	const v = Math.round(Number(n));
	return Number.isFinite(v) && v >= 1 ? v : 1;
};

export function copiesTotal(src: CopiesSource): number {
	const copies = whole(src.copies);
	if (src.seed) return copies;
	const stored = src.runs != null && Number(src.runs) >= 1 ? whole(src.runs) : null;
	return copies * (stored ?? whole(src.kitRuns));
}

/** Largest `runs` per part slug over template plates (any layout) that hold only that part and are not per-part runs. */
export function kitRunsBySlug(
	plates: { runs: number; perPartRuns?: boolean | null; parts: string[] }[]
): Map<string, number> {
	const out = new Map<string, number>();
	for (const p of plates) {
		if (p.perPartRuns || !Array.isArray(p.parts) || p.parts.length !== 1) continue;
		out.set(p.parts[0], Math.max(out.get(p.parts[0]) ?? 1, whole(p.runs)));
	}
	return out;
}
