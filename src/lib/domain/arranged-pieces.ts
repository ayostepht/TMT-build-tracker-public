/**
 * Pieces of a part on the plates the arranger makes. Pure.
 *
 * `ArrangedItem.piece` indexes the part FOOTPRINT's `pieces` (printed objects, named like the kit file's
 * objects), while `Plate.partPieces` holds indexes into `PartDef.components` (the maker's checklist). The
 * two lists come from different sources, so the link is by name, and only when it is exact: every footprint
 * piece reads like exactly one component and the other way round (same count, one to one). Anything less
 * (a footprint of a different shape, a name that matches nothing or two components) writes nothing for that
 * part: it stays whole, as before. A part whose pieces land on one plate, a plate left with no piece (it only held minority copies of a piece cut over plates), or a
 * plate that is printed several times writes nothing either (`validatePartPieces` is the judge).
 */
import { normalizeName } from './plates-match.ts';
import { asPartLike } from './upload-pieces.ts';
import { validatePartPieces, type PiecesProposal } from './plate-pieces.ts';
import type { PartComponent } from './types.ts';

interface ArrangedPlateLike {
	number: number;
	parts: string[];
	runs: number;
	perPartRuns?: boolean;
	items: { slug: string; piece: number }[];
}

/** footprint piece index -> component index, or null when the two lists do not pair one to one. */
export function pieceToComponent(
	pieceNames: readonly string[],
	components: readonly Pick<PartComponent, 'name'>[]
): number[] | null {
	if (pieceNames.length !== components.length || components.length < 2) return null;
	const comp = components.map((c) => normalizeName(c.name).core);
	const out: number[] = [];
	for (const n of pieceNames) {
		const core = normalizeName(n).core;
		const hits = core ? comp.flatMap((c, i) => (c === core ? [i] : [])) : [];
		if (hits.length !== 1 || out.includes(hits[0])) return null;
		out.push(hits[0]);
	}
	return out;
}

/** plate number -> part slug -> component indexes, for the parts the arrangement splits over plates. */
export function arrangedPartPieces(
	plates: readonly ArrangedPlateLike[],
	parts: readonly {
		slug: string;
		name: string;
		components: readonly Pick<PartComponent, 'name'>[];
	}[],
	footprints: ReadonlyMap<string, { pieces: readonly { name: string }[] }>
): PiecesProposal {
	const out: PiecesProposal = {};
	for (const part of parts) {
		const fp = footprints.get(part.slug);
		if (!fp || part.components.length < 2) continue;
		const holding = plates.filter((p) => p.parts.includes(part.slug));
		if (holding.length < 2) continue;
		if (holding.some((p) => p.perPartRuns || Math.max(1, p.runs || 1) > 1)) continue;
		const map = pieceToComponent(
			fp.pieces.map((p) => p.name),
			part.components
		);
		if (!map) continue;
		// copies of each component per plate; a piece cut over several plates (Buckle Holder ×5) goes to the
		// plate holding most copies, a tie to the lower plate number
		const copies = new Map<number, Map<number, number>>();
		for (const pl of holding)
			for (const it of pl.items) {
				const c = it.slug === part.slug ? map[it.piece] : undefined;
				if (c === undefined) continue;
				const per = copies.get(c) ?? new Map<number, number>();
				per.set(pl.number, (per.get(pl.number) ?? 0) + 1);
				copies.set(c, per);
			}
		const proposal: PiecesProposal = {};
		for (const pl of holding) (proposal[pl.number] ??= {})[part.slug] = [];
		for (const [c, per] of [...copies].sort((x, y) => x[0] - y[0])) {
			let best: number | null = null;
			for (const [n, k] of per)
				if (best === null || k > per.get(best)! || (k === per.get(best)! && n < best)) best = n;
			if (best !== null) proposal[best][part.slug].push(c);
		}
		const ok = validatePartPieces(
			{
				parts: asPartLike(parts),
				plates: plates.map((p) => ({ number: p.number, parts: p.parts }))
			},
			proposal
		).ok;
		if (!ok) continue;
		for (const [n, per] of Object.entries(proposal)) Object.assign((out[+n] ??= {}), per);
	}
	return out;
}
