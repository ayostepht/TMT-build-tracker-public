/**
 * Pieces of a part per plate ("a part on several plates"). Pure: no DB, Svelte or Node imports.
 *
 * `Plate.partPieces` (stored in `build_plates.part_pieces`) maps a part slug to the component
 * indexes of that part printed ON THAT PLATE (the same indexes as `PrintRun.comps`,
 * `PartState.printingComps` and `PartState.comps`). A slug that is absent means "the whole part"
 * (a part on one plate, or an older build): nothing changes for it.
 *
 * Assignment rule (`validatePartPieces`): for a part named by any plate, every piece is on exactly
 * one of the plates that hold the part, and every holding plate has at least one piece.
 *
 * State: a plate print of a split part is a piece print of that plate's pieces (see
 * `expandPlateRun` and `startPrinting` in actions.ts); `platePartProgress` derives one plate's
 * status and "n of y pieces" from the part's ticks.
 */
import { piecesLeft, printingPieces } from './actions.ts';
import type {
	BuildView,
	PartDef,
	PartState,
	PartStatus,
	Plate,
	PrintRun,
	PrintRunInput
} from './types.ts';

/** Plate number -> (part slug -> piece indexes): a proposed assignment (a whole build's, or one part's). */
export type PiecesProposal = Record<number, Record<string, number[]>>;

type PlateLike = Pick<Plate, 'number' | 'parts'> & Partial<Pick<Plate, 'name'>>;
type PartLike = Pick<PartDef, 'slug' | 'name' | 'components'>;

/**
 * The pieces of part `slug` on plate `plate`, sorted, or null when the part is not split there: the
 * plate records no list for it, the part has fewer than two pieces, the list (read against the part's
 * CURRENT components) is empty or covers every piece, or the plate is a perPartRuns / multi-run plate
 * (a piece print there would miscount runs; it counts the whole part as before).
 */
export function platePieces(
	view: Pick<BuildView, 'plates' | 'parts'>,
	plate: Plate | number,
	slug: string
): number[] | null {
	const pl = typeof plate === 'number' ? view.plates.find((p) => p.number === plate) : plate;
	const raw = pl?.partPieces?.[slug];
	if (!pl || !Array.isArray(raw) || !raw.length || !pl.parts.includes(slug)) return null;
	if (pl.perPartRuns || Math.max(1, pl.runs || 1) > 1) return null;
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	if (n < 2) return null;
	const ok = [...new Set(raw)].filter((i) => Number.isInteger(i) && i >= 0 && i < n);
	return ok.length && ok.length < n ? ok.sort((a, b) => a - b) : null;
}

/** Plates (ascending) on which `slug` is split, i.e. `platePieces` is not null. */
export function splitPlates(view: Pick<BuildView, 'plates' | 'parts'>, slug: string): Plate[] {
	return view.plates.filter((p) => platePieces(view, p, slug));
}

/** Part slugs of a plate that are split on it. */
export function splitSlugsOn(view: Pick<BuildView, 'plates' | 'parts'>, plate: Plate): string[] {
	return plate.parts.filter((s) => platePieces(view, plate, s));
}

/** `partPieces` with entries for slugs that are not in `parts` dropped (any path that changes a plate's parts). */
export function prunePartPieces(
	parts: readonly string[],
	partPieces: Record<string, number[]> | null | undefined
): Record<string, number[]> {
	const out: Record<string, number[]> = {};
	for (const [slug, list] of Object.entries(partPieces ?? {}))
		if (parts.includes(slug) && Array.isArray(list) && list.length) out[slug] = list;
	return out;
}

/** The share (0..1] of the part's pieces that plate `plate` carries: pieces / all pieces; 1 when not split there. */
export function platePieceShare(
	view: Pick<BuildView, 'plates' | 'parts'>,
	plate: Plate,
	slug: string
): number {
	const mine = platePieces(view, plate, slug);
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	return mine && n > 0 ? mine.length / n : 1;
}

export interface PlatePartProgress {
	/** This plate's own status of the part. */
	status: PartStatus;
	/** Pieces of the plate that are ticked, and how many the plate has ("n of y pieces"). */
	done: number;
	of: number;
	/** The plate's piece indexes. */
	pieces: number[];
}

/**
 * Status and "n of y pieces" of a split part ON one plate, or null when the part is not split there.
 * Printed = every piece of the plate ticked. Printing = the part is on the printer and the print is a
 * whole-part print or includes pieces of this plate. Reprint = the part is flagged Reprint and this
 * plate's latest run failed (or the flag was set by hand and no holding plate has a failed run).
 */
export function platePartProgress(
	view: BuildView,
	plateNumber: number,
	slug: string
): PlatePartProgress | null {
	const plate = view.plates.find((p) => p.number === plateNumber);
	const st = view.state[slug];
	const pieces = plate ? platePieces(view, plate, slug) : null;
	if (!plate || !st || !pieces) return null;
	const done = pieces.filter((i) => st.comps?.[String(i)]).length;
	const base = { done, of: pieces.length, pieces };
	if (done === pieces.length || st.status === 'Printed') {
		return { ...base, status: 'Printed', done: st.status === 'Printed' ? pieces.length : done };
	}
	if (st.status === 'Printing') {
		const on = printingPieces(view, slug);
		const mine = !on || on.some((i) => pieces.includes(i));
		if (mine) return { ...base, status: 'Printing' };
	}
	if (st.status === 'Reprint') {
		const last = (n: number) => {
			const mineHere = platePieces(view, n, slug) ?? [];
			return [...view.runs]
				.reverse()
				.find(
					(r) =>
						r.plateNumber === n &&
						(!r.partSlug || r.partSlug === slug) &&
						(!r.comps?.length || r.comps.some((i) => mineHere.includes(i)))
				);
		};
		const mine = last(plateNumber);
		const anyFailed = splitPlates(view, slug).some((p) => last(p.number)?.result === 'Failed');
		if (mine ? mine.result === 'Failed' : !anyFailed) return { ...base, status: 'Reprint' };
	}
	return { ...base, status: 'To print' };
}

/**
 * Expand a plate-level run (a plate, no part, no pieces) into the runs to insert when the plate holds
 * a split part: one piece run (`partSlug` + explicit `comps`) per split part, and, when the plate also
 * has other parts, one plate run narrowed to those (`partSlugs`). The first row carries grams, hours
 * and note; the later rows are empty. History keeps explicit lists, so a later edit of the plate's
 * pieces never rewrites a log. Returns `[run]` unchanged for anything else (a Partial, a part-narrowed
 * run, no split part).
 */
export function expandPlateRun(view: BuildView, run: PrintRunInput): PrintRunInput[] {
	if (run.plateNumber == null || run.comps?.length || run.partSlug) return [run];
	if (run.result !== 'Success' && run.result !== 'Failed') return [run];
	const plate = view.plates.find((p) => p.number === run.plateNumber);
	if (!plate) return [run];
	const targets = run.partSlugs?.length
		? plate.parts.filter((s) => run.partSlugs!.includes(s))
		: plate.parts;
	const split = targets.filter((s) => platePieces(view, plate, s) && view.state[s]);
	if (!split.length) return [run];
	const others = targets.filter((s) => !split.includes(s));
	const rest = { grams: null, hours: null, estSeconds: null, note: '' };
	const rows: PrintRunInput[] = [];
	if (others.length) rows.push({ ...run, partSlug: null, partSlugs: others });
	for (const s of split)
		rows.push({
			...run,
			...(rows.length ? rest : {}),
			partSlug: s,
			partSlugs: null,
			comps: platePieces(view, plate, s)!
		});
	return rows;
}

export interface PiecesIssue {
	slug: string;
	plate: number | null;
	message: string;
}

/**
 * Check a proposed assignment. `proposal[plateNumber][slug]` = piece indexes. For every part named in
 * any plate's entry: the part has two or more pieces; each plate that names it holds it; every plate
 * that holds it (`plates[].parts`) names it with at least one piece; every piece is a real index, on
 * exactly one plate (none missing, none doubled). Parts not named are not checked (whole part).
 * `messages` are readable by a maker. Pure; the upload picker, the editor and the server all use it.
 */
export function validatePartPieces(
	ctx: { parts: readonly PartLike[]; plates: readonly PlateLike[] },
	proposal: PiecesProposal
): { ok: boolean; issues: PiecesIssue[]; messages: string[] } {
	const issues: PiecesIssue[] = [];
	const add = (slug: string, plate: number | null, message: string) =>
		issues.push({ slug, plate, message });
	const named = new Set<string>();
	for (const per of Object.values(proposal ?? {}))
		for (const s of Object.keys(per ?? {})) named.add(s);
	const label = (pl: PlateLike) => `plate ${pl.number}`;
	for (const slug of named) {
		const part = ctx.parts.find((p) => p.slug === slug);
		if (!part) {
			add(slug, null, `Unknown part "${slug}"`);
			continue;
		}
		const n = part.components.length;
		const pname = part.name;
		if (n < 2) {
			add(slug, null, `${pname} has no separate pieces`);
			continue;
		}
		const holding = ctx.plates.filter((p) => p.parts.includes(slug));
		for (const num of Object.keys(proposal))
			if (proposal[+num]?.[slug] && !holding.some((p) => p.number === +num))
				add(slug, +num, `${pname} is not on plate ${num}`);
		if (holding.length < 2) {
			add(slug, null, `${pname} is on one plate only, so it needs no list of pieces`);
			continue;
		}
		const owner = new Map<number, number>();
		for (const pl of holding) {
			const list = proposal[pl.number]?.[slug];
			if (!Array.isArray(list) || !list.length) {
				add(slug, pl.number, `${pname}: ${label(pl)} has no piece of it`);
				continue;
			}
			const seenHere = new Set<number>();
			for (const i of list) {
				if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= n) {
					add(slug, pl.number, `${pname}: ${label(pl)} lists a piece that does not exist`);
					continue;
				}
				if (seenHere.has(i)) continue;
				seenHere.add(i);
				const prev = owner.get(i);
				if (prev !== undefined)
					add(
						slug,
						pl.number,
						`${pname}: ${part.components[i]?.name || `piece ${i + 1}`} is on plates ${prev} and ${pl.number}`
					);
				else owner.set(i, pl.number);
			}
		}
		const missing = part.components.map((_, i) => i).filter((i) => !owner.has(i));
		if (missing.length)
			add(
				slug,
				null,
				`${pname}: ${missing.length === 1 ? 'a piece is' : `${missing.length} pieces are`} on no plate (${missing
					.map((i) => part.components[i]?.name || `piece ${i + 1}`)
					.join(', ')})`
			);
	}
	return { ok: issues.length === 0, issues, messages: [...new Set(issues.map((i) => i.message))] };
}

/** The assignment `view` records now, for part `slug`: plate number -> pieces, over the plates where it is split; null when it is not split. */
export function currentPieceAssignment(
	view: Pick<BuildView, 'plates' | 'parts'>,
	slug: string
): Record<number, number[]> | null {
	const out: Record<number, number[]> = {};
	for (const p of view.plates) {
		const l = platePieces(view, p, slug);
		if (l) out[p.number] = l;
	}
	return Object.keys(out).length ? out : null;
}

/** `validatePartPieces` for a view: its plates and parts as context. */
export function validateViewPieces(view: BuildView, proposal: PiecesProposal) {
	return validatePartPieces({ parts: view.parts, plates: view.plates }, proposal);
}

/** Parts that are on two or more plates with more than one piece: the ones a "Pieces on this plate" editor applies to. */
export function splittableParts(view: BuildView, plate: Plate): PartDef[] {
	return plate.parts
		.map((s) => view.parts.find((p) => p.slug === s))
		.filter(
			(p): p is PartDef =>
				!!p &&
				p.components.length >= 2 &&
				view.plates.filter((x) => x.parts.includes(p.slug)).length >= 2
		);
}

const span = (a: number, b: number): number[] =>
	Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);

/**
 * Old whole-plate logs on a plate of copies of one part (the tires) that is stored as several runs, read
 * as piece runs: before pieces existed, one Success there was one of N prints, so it stands for
 * copies / N pieces (rounded down; the last print takes the rest), the next unticked share in log order.
 * A Failed run covers the share the next Success would, and ticks nothing. Stored rows are never
 * rewritten: this is read at load and again before every replay, and is idempotent (a run it
 * derived, `legacyOf`, is reset and derived again). New logs on such a plate always carry explicit
 * `comps` (the server expands them), so a log without them is an old one. A plate stored as one run keeps
 * its logs as they are: one Success there is all the pieces. Runs past the Nth Success stay as logged.
 */
export function readLegacyRuns(
	view: { plates: readonly Plate[]; parts: readonly PartDef[] },
	runs: PrintRun[]
): PrintRun[] {
	const legacy = new Map<number, { slug: string; of: number; copies: number }>();
	for (const pl of view.plates) {
		if (!pl.legacyRuns || pl.legacyRuns < 2 || pl.parts.length !== 1 || pl.perPartRuns) continue;
		const copies = view.parts.find((p) => p.slug === pl.parts[0])?.copies;
		if (copies && copies >= pl.legacyRuns)
			legacy.set(pl.number, { slug: pl.parts[0], of: pl.legacyRuns, copies });
	}
	if (!legacy.size) return runs;
	const wins = new Map<number, number>();
	return runs.map((r) => {
		const l = r.plateNumber == null ? undefined : legacy.get(r.plateNumber);
		if (!l) return r;
		const raw: PrintRun =
			r.legacyOf !== undefined ? { ...r, partSlug: null, comps: null, legacyOf: undefined } : r;
		if (raw.partSlug || raw.partSlugs?.length || raw.comps?.length) return r;
		if (raw.result !== 'Success' && raw.result !== 'Failed') return raw;
		const j = wins.get(r.plateNumber!) ?? 0;
		if (j >= l.of) return raw;
		const size = Math.floor(l.copies / l.of);
		const comps = span(j * size, j === l.of - 1 ? l.copies : (j + 1) * size);
		if (raw.result === 'Success') wins.set(r.plateNumber!, j + 1);
		return { ...raw, partSlug: l.slug, comps, legacyOf: l.of };
	});
}

/**
 * A copies part between two prints of its old multi-run plate was stored as Printing; as pieces it is
 * To print with its pieces ticked. Only a part with nothing on the printer (no start time, no piece list).
 */
export function readLegacyState(
	view: { plates: readonly Plate[]; runs: readonly PrintRun[] },
	state: Record<string, PartState>
): Record<string, PartState> {
	let out = state;
	for (const pl of view.plates) {
		if (!pl.legacyRuns) continue;
		for (const slug of pl.parts) {
			const st = state[slug];
			if (st?.status !== 'Printing' || st.startedAt || st.printingComps?.length) continue;
			if (!view.runs.some((r) => r.legacyOf && r.partSlug === slug && r.result === 'Success'))
				continue;
			if (out === state) out = { ...state };
			out[slug] = { ...st, status: 'To print' };
		}
	}
	return out;
}

/**
 * A plate whose only active part is N identical copies of one piece (the tires) with two or more pieces
 * still to print, on a plate that prints once: every way of starting, linking or logging a print of it
 * asks "How many tires in this print?" (the count of the first `left` pieces). Null for anything else
 * (several parts, real named pieces, a part split over plates, a plate that prints in several runs).
 */
export function copiesOnlyPart(
	view: BuildView,
	plateNumber: number
): { slug: string; name: string; of: number; left: number[] } | null {
	const plate = view.plates.find((p) => p.number === plateNumber);
	if (!plate || plate.perPartRuns || plate.runs > 1 || plate.parts.length !== 1) return null;
	const slug = plate.parts[0];
	const part = view.parts.find((p) => p.slug === slug);
	const st = view.state[slug];
	if (!part?.copies || !st || st.status === 'Printed') return null;
	if (plate.partPieces?.[slug]) return null;
	const left = piecesLeft(view, slug);
	return left.length >= 2 ? { slug, name: part.name, of: part.components.length, left } : null;
}
