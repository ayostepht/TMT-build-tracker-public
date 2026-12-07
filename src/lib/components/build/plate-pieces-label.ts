import { loggedPieces } from '#lib/domain/actions.ts';
import { platePartProgress } from '#lib/domain/plate-pieces.ts';
import type { BuildView, Plate } from '#lib/domain/types.ts';

/**
 * The pieces count shown beside a plate's "x/y printed", worded like the Print tab's part row
 * (`PartRow.svelte`): "n/16 pieces" for a plate that holds only the copies part (the tires), "n of y
 * pieces" for the share of a split part that this plate carries. Null for every other plate (several
 * parts, a whole multi-piece part, a plate that prints in several runs), which keeps just "x/y printed".
 */
export function platePiecesLabel(view: BuildView, plate: Plate): string | null {
	if (plate.parts.length !== 1 || plate.perPartRuns || plate.runs > 1) return null;
	const slug = plate.parts[0];
	const part = view.parts.find((p) => p.slug === slug);
	const st = view.state[slug];
	if (!part || !st) return null;
	const split = platePartProgress(view, plate.number, slug);
	if (split) return `${split.done} of ${split.of} pieces`;
	if (!part.copies || part.components.length < 2) return null;
	const locked = new Set(loggedPieces(view, slug));
	const done = part.components.filter((_, i) => st.comps?.[String(i)] || locked.has(i)).length;
	return `${done}/${part.components.length} pieces`;
}
