/**
 * Pieces of a part per plate for an uploaded 3MF ("a part on several plates"). Pure: no DB, Svelte or Node
 * imports; the upload review (`PlateUpload.svelte`) and the server (`applyUpload`) use the same functions.
 *
 * When a part with two or more pieces (`PartDef.components`) is mapped to objects on two or more file plates
 * that "Use these plates" will create, each of those plates records which pieces it prints
 * (`Plate.partPieces`, see `plate-pieces.ts`). The picker is prefilled from the object names; the maker
 * corrects it; every piece must end up on exactly one plate (`validatePartPieces`).
 *
 * Not split: a part on a plate that is printed several times or per part (twins, `runs > 1`): a piece print
 * there would miscount runs (`platePieces` ignores such plates), so a part that sits on one of those has no
 * picker and no entry (it counts whole, as before). Custom parts are out of scope.
 */
import { normalizeName } from './plates-match.ts';
import { validatePartPieces, type PiecesProposal } from './plate-pieces.ts';
import type { PartComponent } from './types.ts';

export interface PiecePart {
	slug: string;
	name: string;
	components: readonly Pick<PartComponent, 'name'>[];
	custom?: unknown;
}

/** A plate that "Use these plates" will create, as far as pieces are concerned. */
export interface PieceRow {
	number: number;
	parts: string[];
	runs: number;
	perPartRuns: boolean;
}

/** `validatePartPieces` wants whole components; only their names matter to it. */
export const asPartLike = (parts: readonly PiecePart[]) =>
	parts.map((p) => ({
		slug: p.slug,
		name: p.name,
		components: p.components.map((c) => ({ name: c.name, settings: '' }))
	}));

/** A plate that can carry a piece list (the same rule as `platePieces`). */
const splittable = (r: PieceRow) => !r.perPartRuns && Math.max(1, r.runs || 1) <= 1;

/**
 * Parts that need a list of pieces per plate: two or more pieces, not custom, on two or more of the rows,
 * and every holding row can be split. Plates ascending.
 */
export function splitCandidates(
	parts: readonly PiecePart[],
	rows: readonly PieceRow[]
): { slug: string; plates: number[] }[] {
	const out: { slug: string; plates: number[] }[] = [];
	for (const p of parts) {
		if (p.custom || p.components.length < 2) continue;
		const holding = rows.filter((r) => r.parts.includes(p.slug));
		if (holding.length < 2 || !holding.every(splittable)) continue;
		out.push({ slug: p.slug, plates: holding.map((r) => r.number).sort((a, b) => a - b) });
	}
	return out;
}

/**
 * The index of the piece an object name stands for, or null: the name is the same as one piece's once
 * decoration is removed (case, extension, `REV x`, a ×N count, vendor prefix), and no other piece reads
 * the same. Left and right differ by their tokens, so they never mix.
 */
export function matchPieceIndex(
	objectName: string,
	components: readonly Pick<PartComponent, 'name'>[]
): number | null {
	const o = normalizeName(objectName).core;
	if (!o) return null;
	const hits = components.flatMap((c, i) => (normalizeName(c.name).core === o ? [i] : []));
	return hits.length === 1 ? hits[0] : null;
}

/** An object of the file that is mapped to a part. */
export interface MappedObject {
	plate: number;
	name: string;
	/** How many of it the plate holds. */
	count: number;
	slug: string;
}

/**
 * First guess of the pieces per plate for the candidate parts, from the object names: each piece goes to the
 * plate that holds most copies of the object named like it (a "×5" piece counts with the plate holding the
 * most; a tie goes to the lower plate). A piece no object names stays on no plate. Every candidate plate has
 * a (maybe empty) list; the lists are sorted.
 */
export function prefillPieces(
	parts: readonly PiecePart[],
	candidates: readonly { slug: string; plates: number[] }[],
	objects: readonly MappedObject[]
): PiecesProposal {
	const out: PiecesProposal = {};
	for (const c of candidates) {
		const part = parts.find((p) => p.slug === c.slug);
		if (!part) continue;
		const copies = new Map<number, Map<number, number>>(); // piece -> plate -> copies
		for (const o of objects) {
			if (o.slug !== c.slug || !c.plates.includes(o.plate)) continue;
			const i = matchPieceIndex(o.name, part.components);
			if (i === null) continue;
			const per = copies.get(i) ?? new Map<number, number>();
			per.set(o.plate, (per.get(o.plate) ?? 0) + Math.max(1, o.count || 1));
			copies.set(i, per);
		}
		const lists = new Map<number, number[]>(c.plates.map((n) => [n, []]));
		for (const [piece, per] of [...copies].sort((a, b) => a[0] - b[0])) {
			let best: number | null = null;
			for (const n of c.plates)
				if (per.has(n) && (best === null || per.get(n)! > per.get(best)!)) best = n;
			if (best !== null) lists.get(best)!.push(piece);
		}
		for (const [n, list] of lists) (out[n] ??= {})[c.slug] = list;
	}
	return out;
}

export interface UploadPiecesCheck {
	ok: boolean;
	/** Readable sentences naming what is missing or doubled. */
	messages: string[];
	/** The assignment to store: candidate parts only, lists sorted and distinct. */
	assignment: PiecesProposal;
}

/**
 * Check a proposal against the rows the upload will create. Every candidate part must be listed on each of
 * its plates and every piece must be on exactly one plate. A part that is not a candidate (one plate only, a
 * multi-run plate, a custom part, an unknown slug) must not be listed.
 */
export function checkUploadPieces(
	parts: readonly PiecePart[],
	rows: readonly PieceRow[],
	proposal: PiecesProposal
): UploadPiecesCheck {
	const candidates = splitCandidates(parts, rows);
	const isCandidate = new Set(candidates.map((c) => c.slug));
	const messages: string[] = [];
	const nameOf = (slug: string) => parts.find((p) => p.slug === slug)?.name ?? slug;
	const named = new Set<string>();
	for (const per of Object.values(proposal))
		for (const [slug, list] of Object.entries(per ?? {})) if (list) named.add(slug);
	for (const slug of named)
		if (!isCandidate.has(slug))
			messages.push(
				`${nameOf(slug)} is not on two or more plates that are printed once, so it takes no list of pieces`
			);
	// every candidate is named on each of its plates, so a plate left empty is reported
	const full: PiecesProposal = {};
	for (const c of candidates)
		for (const n of c.plates) (full[n] ??= {})[c.slug] = proposal[n]?.[c.slug] ?? [];
	const v = validatePartPieces({ parts: asPartLike(parts), plates: rows }, full);
	messages.push(...v.messages);
	const assignment: PiecesProposal = {};
	if (!messages.length)
		for (const [n, per] of Object.entries(full))
			assignment[+n] = Object.fromEntries(
				Object.entries(per).map(([s, l]) => [s, [...new Set(l)].sort((a, b) => a - b)])
			);
	return { ok: messages.length === 0, messages: [...new Set(messages)], assignment };
}
