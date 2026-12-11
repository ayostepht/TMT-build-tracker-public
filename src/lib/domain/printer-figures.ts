/**
 * Print planner, Phase 2: small pure helpers around per-printer figures (docs/dev/plans/print-planner.md 3):
 * the "9 h 24 min on Garage Centauri · 7 h 48 min on P1S" line, and which printer the upload review offers
 * for a file sliced for another printer. No DB, Svelte or Node imports.
 */
import type { Plate, PlanPrinter } from './types.ts';

/** "9 h 24 min", "45 min", "2 h". */
export function fmtHMin(seconds: number): string {
	const m = Math.max(1, Math.round(seconds / 60));
	const h = Math.floor(m / 60);
	const r = m % 60;
	return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`;
}

export interface FigureItem {
	printerId: string;
	name: string;
	seconds: number;
}

/** The plate's figures with a time, in the workspace's printer order. */
export function figureItems(
	plate: Pick<Plate, 'printerFigures'>,
	printers: readonly Pick<PlanPrinter, 'id' | 'name'>[]
): FigureItem[] {
	const out: FigureItem[] = [];
	for (const p of printers) {
		const s = plate.printerFigures?.[p.id]?.estSeconds;
		if (s && s > 0) out.push({ printerId: p.id, name: p.name, seconds: s });
	}
	return out;
}

/** The compact line for a plate that has times for two or more printers; null otherwise. */
export function figureLine(items: readonly FigureItem[]): string | null {
	if (items.length < 2) return null;
	return items.map((i) => `${fmtHMin(i.seconds)} on ${i.name}`).join(' · ');
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The printer the review offers for "Times for another printer": the planned printer of most of the plates
 * the file matched, else the printer whose catalog model is named by the file's `printer` setting (the longest
 * model name wins), else null.
 */
export function defaultFigurePrinter(
	printers: readonly Pick<PlanPrinter, 'id' | 'catalogId'>[],
	matched: readonly Pick<Plate, 'plannedPrinterId'>[],
	fileModel: string | null,
	modelOf: (catalogId: string) => string | null
): string | null {
	const tally = new Map<string, number>();
	for (const p of matched)
		if (p.plannedPrinterId && printers.some((x) => x.id === p.plannedPrinterId))
			tally.set(p.plannedPrinterId, (tally.get(p.plannedPrinterId) ?? 0) + 1);
	const top = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
	if (top) return top;
	const file = fileModel ? norm(fileModel) : '';
	if (!file) return null;
	let best: { id: string; len: number } | null = null;
	for (const p of printers) {
		const m = p.catalogId ? modelOf(p.catalogId) : null;
		const n = m ? norm(m) : '';
		if (n && file.includes(n) && (!best || n.length > best.len)) best = { id: p.id, len: n.length };
	}
	return best?.id ?? null;
}
