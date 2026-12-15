/*
 * Stand-ins for custom pieces (3D preview only).
 *
 * DISPLAY ONLY: a custom piece (the maker's own 3MF) has no 3D model. When it replaces kit parts
 * (`replaces`) and those are marked "Not printing", the viewer keeps drawing the replaced parts' own
 * placed shapes in the piece's colour, so the chair shows no gap (maintainer, 2026-12-13). Same
 * mechanism as the variant stand-ins in `variants.ts` (`standInMap`): replaced slug → owner slug.
 * Nothing here reads or writes plates, accounting or placements; parts are never re-oriented.
 */
import type { BuildView, CustomPiece, PartDef } from './types.ts';

/**
 * replaced kit slug → custom part slug that stands in for it.
 *
 * Only replaced parts that are currently skipped ("Not printing") and have placed geometry map: a part
 * the maker brought back is drawn as itself, and a part hidden for another reason (an inactive variant
 * option is never in `skippedKit`) stays hidden. Whether the custom part itself prints does not matter.
 * Several parts: replaced parts are spread in order (replaced[i] → parts[i % n]) so each is reachable by
 * tap; the first piece to list a kit part wins.
 */
export function customStandInMap(
	pieces: CustomPiece[],
	skippedKit: Iterable<string>,
	hasGeometry: (slug: string) => boolean
): Map<string, string> {
	const skipped = new Set(skippedKit);
	const map = new Map<string, string>();
	for (const piece of pieces) {
		if (!piece.parts.length) continue;
		piece.replaces
			.filter((s) => skipped.has(s) && hasGeometry(s) && !map.has(s))
			.forEach((s, i) => map.set(s, piece.parts[i % piece.parts.length]));
	}
	return map;
}

/** Hex of each custom part slug as the build shows it (its filament slot), printing or not. */
export function customPartColors(
	view: Pick<BuildView, 'parts' | 'skipped' | 'filaments'>,
	slugs: Iterable<string>
): Record<string, string> {
	const hex = new Map(view.filaments.map((f) => [f.key, f.hex]));
	const out: Record<string, string> = {};
	for (const slug of slugs) {
		const role = view.parts.find((p) => p.slug === slug && p.custom)?.role;
		const h = hex.get(role ?? view.skipped.find((s) => s.slug === slug && s.custom)?.role ?? '');
		if (h) out[slug] = h;
	}
	return out;
}

/**
 * The custom part a stand-in shape selects, as a `PartDef` for the part sheet (which shows no color or
 * skip controls for it). A skipped custom part is not in `view.parts`, so it is rebuilt from `skipped`.
 */
export function customStandInPart(
	view: Pick<BuildView, 'parts' | 'skipped' | 'customPieces'>,
	slug: string
): PartDef | null {
	const live = view.parts.find((p) => p.slug === slug && p.custom);
	if (live) return live;
	const s = view.skipped.find((x) => x.slug === slug && x.custom);
	if (!s) return null;
	const pieceId = view.customPieces.find((c) => c.parts.includes(slug))?.id ?? '';
	return {
		slug,
		name: s.name,
		section: '',
		role: s.role,
		defaultRole: s.role,
		locked: false,
		bomGrams: null,
		qty: 1,
		walls: null,
		infill: '',
		supports: '',
		brim: null,
		sourceFile: '',
		notes: [],
		components: [],
		allowedMaterials: [],
		symmetryGroup: null,
		variantGroup: null,
		variantOption: null,
		guideRefs: [],
		sort: 0,
		custom: { pieceId }
	} as PartDef;
}
