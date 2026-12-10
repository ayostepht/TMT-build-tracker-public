/**
 * Pieces of a part per plate for an uploaded 3MF ("a part on several plates"). Pure: no DB, Svelte or Node
 * imports; the upload review (`PlateUpload.svelte`) and the server (`applyUpload`) use the same functions.
 *
 * When a part with two or more pieces (`PartDef.components`) is mapped to objects on two or more file plates
 * that "Use these plates" will create, each of those plates records which pieces it prints
 * (`Plate.partPieces`, see `plate-pieces.ts`). The picker is prefilled from the object names; the maker
 * corrects it; every piece must end up on exactly one plate (`validatePartPieces`).
 *
 * "Keep my plates" (template mode) can record pieces too, on the build's own plates: `matchesOwnPlate` says
 * which of them a file plate stands for (it also decides which plates take their own file plate's time and
 * grams), `keepPlatePieces` which parts the maker is offered and which are left alone, and why.
 *
 * Not split: a part on a plate that is printed several times or per part (twins, `runs > 1`): a piece print
 * there would miscount runs (`platePieces` ignores such plates), so a part that sits on one of those has no
 * picker and no entry (it counts whole, as before). Custom parts are out of scope.
 */
import { normalizeName } from './plates-match.ts';
import { currentPieceAssignment, validatePartPieces, type PiecesProposal } from './plate-pieces.ts';
import { partRuns } from './logrun.ts';
import type { BuildView, PartComponent } from './types.ts';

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

// ---- "Keep my plates": pieces on the build's own plates

/** A build plate, as far as the file-plate match is concerned (a stored row or a view plate). */
export interface OwnPlateLike {
	number: number;
	parts: readonly string[];
	runs: number;
	perPartRuns?: boolean | null;
	source?: string | null;
}

/** A file plate the upload would use, as the match sees it. */
export interface FilePlateRow {
	number: number;
	parts: readonly string[];
	runs: number;
	perPartRuns: boolean;
}

const setKey = (parts: readonly string[]) => [...parts].sort().join(',');

/**
 * Whether a file plate stands for one of the build's own plates in "Keep my plates": the same number, a
 * plate an earlier upload made (`upload:` source), the same set of parts, the same runs and the same
 * per-part runs. The one rule for both the plate taking its file plate's own time and grams and the pieces
 * picker, so the two never disagree about which plates were matched.
 */
export const matchesOwnPlate = (plate: OwnPlateLike, row: FilePlateRow): boolean =>
	plate.number === row.number &&
	!!plate.source?.startsWith('upload:') &&
	setKey(plate.parts) === setKey(row.parts) &&
	plate.runs === row.runs &&
	!!plate.perPartRuns === row.perPartRuns;

/** Numbers of the build plates that some file row stands for. */
export function matchedPlates(
	plates: readonly OwnPlateLike[],
	rows: readonly FilePlateRow[]
): Set<number> {
	return new Set(
		plates.filter((p) => rows.some((r) => matchesOwnPlate(p, r))).map((p) => p.number)
	);
}

/** A part the maker can record pieces for in "Keep my plates": every plate that holds it. */
export interface KeepPiecesPart {
	slug: string;
	name: string;
	/** Every build plate that holds the part, ascending (all of them were matched by the file). */
	plates: number[];
	/** The assignment recorded now (plate -> pieces) when the part is already split on every one of its plates. */
	current: Record<number, number[]> | null;
}

/** A part the file touches that is left as it is, with the sentence that says why. */
export interface KeepPiecesNote {
	slug: string;
	/** The lowest holding plate the file matched: where the sentence is shown. */
	plate: number;
	message: string;
}

export const platesText = (n: number[]) => `plate${n.length === 1 ? '' : 's'} ${listText(n)}`;
function listText(n: readonly (number | string)[]): string {
	if (n.length <= 1) return n.join('');
	return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

const MENU = 'Use "Pieces on this plate…" in the part\'s menu on the Print tab.';

/**
 * Which multi-piece parts "Keep my plates" may record pieces for. `matched` = the build plates a file plate
 * stands for (`matchedPlates`), `live` = part slugs on a live printer job. A part is offered when it has two
 * or more pieces, is not custom, sits on two or more plates, every one of them was matched and prints once
 * (the same rule as `splitCandidates`), and nothing has been done with it: To print or Reprint, no piece
 * ticked, no print log, not on the printer. A part the file touches (some holding plate was matched) that
 * fails a rule is left as it is and gets a note. Pure; the review and the server use it.
 */
export function keepPlatePieces(
	view: BuildView,
	matched: ReadonlySet<number>,
	live: ReadonlySet<string>
): { offered: KeepPiecesPart[]; notes: KeepPiecesNote[] } {
	const offered: KeepPiecesPart[] = [];
	const notes: KeepPiecesNote[] = [];
	for (const part of view.parts) {
		if (part.custom || part.components.length < 2) continue;
		const holding = view.plates
			.filter((p) => p.parts.includes(part.slug))
			.sort((a, b) => a.number - b.number);
		if (holding.length < 2) continue;
		const mine = holding.filter((p) => matched.has(p.number));
		if (!mine.length) continue; // the file does not touch this part
		const note = (message: string) =>
			notes.push({ slug: part.slug, plate: mine[0].number, message });
		const other = holding.filter((p) => !matched.has(p.number)).map((p) => p.number);
		if (other.length) {
			note(
				`${part.name} is also on ${platesText(other)}, which this file does not match, so its pieces are not changed here.`
			);
			continue;
		}
		const many = holding.filter((p) => !splittable(p) || !!p.legacyRuns).map((p) => p.number);
		if (many.length) {
			note(
				`${part.name} is on ${platesText(many)}, which prints more than once, so its pieces are not changed here.`
			);
			continue;
		}
		const st = view.state[part.slug];
		const why = !st
			? 'not in this build'
			: st.status === 'Printing' || live.has(part.slug)
				? 'printing now'
				: st.status === 'Printed'
					? 'already marked printed'
					: Object.values(st.comps ?? {}).some(Boolean) || (st.logTicks?.length ?? 0) > 0
						? 'partly ticked off'
						: partRuns(view, part.slug).length
							? 'in the print log'
							: null;
		if (why) {
			note(`${part.name} is ${why}, so its pieces are not changed here. ${MENU}`);
			continue;
		}
		const cur = currentPieceAssignment(view, part.slug);
		offered.push({
			slug: part.slug,
			name: part.name,
			plates: holding.map((p) => p.number),
			current: cur && Object.keys(cur).length === holding.length ? cur : null
		});
	}
	return { offered, notes };
}

// ---- "Times for another printer": file plates matched to the build's plates by content

/** A file plate as the by-content match sees it. `partPieces`: pieces per part when the file's objects name them. */
export interface FileSetPlate extends FilePlateRow {
	partPieces?: Record<string, number[]> | null;
}

/** A build plate as the by-content match sees it, whatever its source. */
export interface OwnSetPlate {
	number: number;
	parts: readonly string[];
	runs: number;
	perPartRuns?: boolean | null;
	partPieces?: Record<string, number[]> | null;
}

const piecesKey = (pp: Record<string, number[]> | null | undefined) =>
	Object.entries(pp ?? {})
		.filter(([, l]) => l?.length)
		.map(([s, l]) => `${s}[${[...l].sort((a, b) => a - b).join(',')}]`)
		.sort()
		.join('|');

/**
 * The same part set, the same runs, the same per-part runs and, when the build plate records pieces, the same
 * pieces. A build plate with no recorded pieces holds its parts whole as far as the build knows, so the pieces
 * a file plate's object names suggest are not held against it.
 */
const sameSet = (plate: OwnSetPlate, file: FileSetPlate): boolean =>
	setKey(plate.parts) === setKey(file.parts) &&
	plate.runs === file.runs &&
	!!plate.perPartRuns === file.perPartRuns &&
	(!piecesKey(plate.partPieces) || piecesKey(plate.partPieces) === piecesKey(file.partPieces));

/**
 * The number of the build plate a file plate stands for, or null. The match is by content (the same part set,
 * the same pieces when recorded, the same runs and per-part runs), so it works for plates of any source
 * (`arranged`, `layout:`, `upload:`), unlike `matchesOwnPlate`. The plate number only breaks ties between
 * identical plates (two plates of tires, say): the same number first, then the nearest. Plates in `taken` are
 * skipped, so two identical file plates map to two identical build plates.
 */
export function matchPlateBySet(
	filePlate: FileSetPlate,
	buildPlates: readonly OwnSetPlate[],
	taken: ReadonlySet<number> = new Set()
): number | null {
	let best: number | null = null;
	for (const p of buildPlates) {
		if (taken.has(p.number) || !sameSet(p, filePlate)) continue;
		if (best === null) best = p.number;
		else {
			const d = Math.abs(p.number - filePlate.number);
			const bd = Math.abs(best - filePlate.number);
			if (d < bd || (d === bd && p.number < best)) best = p.number;
		}
	}
	return best;
}

/** Match every file plate: same-number matches first, then the rest in file order; each build plate is used once. file number -> build number. */
export function matchFilePlates(
	files: readonly FileSetPlate[],
	buildPlates: readonly OwnSetPlate[]
): Map<number, number> {
	const out = new Map<number, number>();
	const taken = new Set<number>();
	for (const f of files) {
		const p = buildPlates.find((x) => x.number === f.number);
		if (p && !taken.has(p.number) && sameSet(p, f)) {
			out.set(f.number, p.number);
			taken.add(p.number);
		}
	}
	for (const f of files) {
		if (out.has(f.number)) continue;
		const n = matchPlateBySet(f, buildPlates, taken);
		if (n === null) continue;
		out.set(f.number, n);
		taken.add(n);
	}
	return out;
}

/**
 * The pieces of each multi-piece part a file plate holds, read from its object names (`matchPieceIndex`). A
 * part whose objects do not all name a piece, or whose pieces are all there, is left out (the whole part).
 */
export function filePlatePieces(
	parts: readonly PiecePart[],
	objects: readonly { slug: string; name: string }[]
): Record<string, number[]> {
	const out: Record<string, number[]> = {};
	for (const slug of new Set(objects.map((o) => o.slug))) {
		const part = parts.find((p) => p.slug === slug);
		if (!part || part.custom || part.components.length < 2) continue;
		const idx = objects
			.filter((o) => o.slug === slug)
			.map((o) => matchPieceIndex(o.name, part.components));
		if (idx.some((i) => i === null)) continue;
		const set = [...new Set(idx as number[])].sort((a, b) => a - b);
		if (set.length < part.components.length) out[slug] = set;
	}
	return out;
}
