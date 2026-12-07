/** Grouping and ordering of the part list. */
import { plateByNumber } from './accounting.ts';
import { loggedPieces, printingPieces } from './actions.ts';
import { filamentLabel } from './labels.ts';
import { platePartProgress, platePieces } from './plate-pieces.ts';
import type { BuildView, PartDef, PartStatus } from './types.ts';

export type GroupBy = 'role' | 'section' | 'plate';

export interface PartGroup {
	key: string; // role key, section name, or plate number as a string ("other" for unplated parts)
	title: string;
	meta: string; // "3/5 printed"
	parts: PartDef[];
}

const STATUS_ORDER: Record<PartStatus, number> = {
	Printing: 0,
	Reprint: 1,
	'To print': 2,
	Printed: 3
};

/**
 * Heading of a plate that holds nothing but copies of one piece (the tires): "0/16 pieces · 2 printing",
 * the same wording as the part's own badge, because "0/1 printed" next to "Print it twice" reads as
 * one thing to print. Null for any other plate (several parts, real named pieces, a part split over plates).
 */
function copiesMeta(view: BuildView, key: string, all: PartDef[]): string | null {
	const plate = /^\d+$/.test(key) ? plateByNumber(view, Number(key)) : undefined;
	const part = all.length === 1 ? all[0] : undefined;
	if (!plate || !part?.copies || plate.perPartRuns || part.components.length < 2) return null;
	if (platePieces(view, plate, part.slug)) return null;
	const st = view.state[part.slug];
	const locked = new Set(loggedPieces(view, part.slug));
	const done = part.components.filter((_, i) => st?.comps[i] || locked.has(i)).length;
	const on = printingPieces(view, part.slug);
	return `${done}/${part.components.length} pieces${on ? ` · ${on.length} printing` : ''}`;
}

export function groupParts(
	view: BuildView,
	by: GroupBy,
	opts: { role: string | 'all'; hidePrinted: boolean; keep?: ReadonlySet<string> }
): PartGroup[] {
	// A part can sit on several plates (split over two plates by an uploaded slice): by plate it is
	// listed under every plate that holds it. Role and section give exactly one key.
	const platesOf = new Map<string, string[]>();
	for (const pl of view.plates)
		for (const s of pl.parts) platesOf.set(s, [...(platesOf.get(s) ?? []), String(pl.number)]);

	const keysOf = (p: PartDef): string[] =>
		by === 'role' ? [p.role] : by === 'section' ? [p.section] : (platesOf.get(p.slug) ?? ['other']);
	const inGroup = (p: PartDef, key: string) => keysOf(p).includes(key);

	const known =
		by === 'role'
			? view.filaments.map((f) => f.key)
			: by === 'section'
				? view.build.sections
				: view.plates.map((p) => String(p.number)).sort((a, b) => +a - +b);
	const keys = [...known];
	for (const p of view.parts) for (const k of keysOf(p)) if (!keys.includes(k)) keys.push(k);

	// By plate, a part split over plates has that plate's own status (its pieces on the plate).
	const statusIn = (p: PartDef, key: string): PartStatus =>
		(by === 'plate' && /^\d+$/.test(key)
			? platePartProgress(view, Number(key), p.slug)?.status
			: undefined) ??
		view.state[p.slug]?.status ??
		'To print';

	const visible = view.parts.filter((p) => opts.role === 'all' || p.role === opts.role);

	const groups: PartGroup[] = [];
	for (const key of keys) {
		const items = visible
			.filter(
				(p) =>
					inGroup(p, key) &&
					!(opts.hidePrinted && statusIn(p, key) === 'Printed' && !opts.keep?.has(p.slug))
			)
			.sort(
				(a, b) => STATUS_ORDER[statusIn(a, key)] - STATUS_ORDER[statusIn(b, key)] || a.sort - b.sort
			);
		if (!items.length) continue;
		const all = view.parts.filter((p) => inGroup(p, key));
		const done = all.filter((p) => statusIn(p, key) === 'Printed').length;
		let title = key;
		if (by === 'role') {
			const f = view.filaments.find((x) => x.key === key);
			title = filamentLabel(f, key);
		} else if (by === 'plate') {
			title =
				key === 'other'
					? 'Other'
					: `Plate ${key} · ${plateByNumber(view, Number(key))?.name || 'Other'}`;
		}
		groups.push({
			key,
			title,
			meta: (by === 'plate' && copiesMeta(view, key, all)) || `${done}/${all.length} printed`,
			parts: items
		});
	}
	return groups;
}
