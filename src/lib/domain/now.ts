/** Data for the "Now printing" cards. */
import {
	partGrams,
	plateByNumber,
	printGrams,
	printingFractions,
	subsetShare,
	weakestGramsSource
} from './accounting.ts';
import { betweenRuns, printingPieces, runInfo } from './actions.ts';
import { plateForPlanned } from './plate-time-on.ts';
import type { BuildView, GramsSource, PartDef, Plate } from './types.ts';

export interface NowCard {
	plate: number;
	name: string;
	parts: PartDef[]; // the parts on the printer (a subset of the plate on multi-color plates)
	roles: string[];
	multiColor: boolean;
	gramsPerRun: number | null; // plateGrams: typed > sliced file > your slice / BOM of its parts
	gramsSource: GramsSource; // where gramsPerRun comes from
	gramsApprox: boolean; // an estimate (BOM based or missing parts)
	gramsUnknown: string[]; // parts on the printer with no weight
	slicerGrams: number | null; // what the slicer field shows, if set
	subset: boolean; // only some parts (or some pieces of a part) of a single-run plate are on the printer: figures are their share
	/** Parts of which only some pieces are on the printer ("Print some pieces…"): the pieces picked, by name. */
	pieces: { slug: string; picked: string[]; of: number }[];
	startedAt: string | null;
	estSeconds: number | null;
	estSource: 'manual' | 'slicer' | 'learned' | 'template' | 'estimate' | null;
	run: { run: number; of: number } | null;
	/**
	 * A live linked printer job names this plate but none of its parts is marked Printing (the plate
	 * was logged or taken over while the printer was still running). The card shows the job and the
	 * plate; it offers no start, finish or time inputs, because the state rules have nothing to start
	 * or finish here.
	 */
	jobOnly: boolean;
}

export function plateOf(view: BuildView, slug: string): Plate | null {
	return view.plates.find((p) => p.parts.includes(slug)) ?? null;
}

/**
 * The plate a Printing part is shown on: when it sits on several plates, the one a live linked job
 * names for it; otherwise (no job, or the job names none of its plates) the first.
 */
function shownPlate(view: BuildView, slug: string): Plate | null {
	const on = view.plates.filter((p) => p.parts.includes(slug));
	if (on.length > 1)
		for (const j of view.liveJobPlates ?? []) {
			if (j.plate == null || !j.slugs.includes(slug)) continue;
			const hit = on.find((p) => p.number === j.plate);
			if (hit) return hit;
		}
	return on[0] ?? null;
}

/**
 * The card of one plate. `here` are the parts shown on it: the Printing parts on the printer, or, for
 * a job-only card, the parts the live job names.
 */
function cardFor(view: BuildView, plate: Plate, here: PartDef[], jobOnly: boolean): NowCard {
	const n = plate.number;
	const slugs = here.map((p) => p.slug);
	const onPlate = plate.parts
		.map((s) => view.parts.find((p) => p.slug === s))
		.filter((p): p is PartDef => !!p);
	const multiColor = new Set(onPlate.map((p) => p.role)).size > 1;
	const raw = plate.perPartRuns ? plate.slicerByPart[slugs[0]] : plate.slicerGrams;
	// Some parts of a plate on the printer (picked on their own): their share of the plate, and the
	// plate's typed total is not theirs to show or edit.
	// A part with only some pieces on the printer counts its pieces' share (by count).
	const frac = printingFractions(view, slugs);
	const pieces = slugs
		.filter((s) => s in frac)
		.map((s) => {
			const part = view.parts.find((p) => p.slug === s)!;
			const on = printingPieces(view, s) ?? [];
			return {
				slug: s,
				picked: on.map((i) => part.components[i]?.name).filter((n): n is string => !!n),
				of: part.components.length
			};
		});
	const share = subsetShare(view, plate, slugs, frac);
	const subset = share < 1;
	const slicerGrams = !subset && typeof raw === 'number' && raw > 0 ? raw : null;
	// A perPartRuns plate prints its parts one by one: add the ones on the printer.
	const infos = plate.perPartRuns
		? slugs.map((s) => partGrams(view, s))
		: [printGrams(view, plate, slugs, frac)];
	const estimate = infos.reduce((a, i) => a + i.perRun, 0);
	const gramsPerRun = estimate > 0 ? estimate : null;
	const runEst = jobOnly ? null : (view.state[slugs[0]]?.runEstSeconds ?? null);
	const startedAt = jobOnly
		? null
		: (slugs
				.map((s) => view.state[s].startedAt)
				.filter((s): s is string => !!s)
				.sort()[0] ?? null);
	// The planned printer's own figure (a file sliced for it, or typed) replaces the plate's time.
	const planned = plateForPlanned(plate);
	const plateEst = planned.estSeconds ? Math.round(planned.estSeconds * share) : 0;
	const estSeconds = runEst || plateEst || null;
	return {
		plate: n,
		name: plate.name || here[0]?.name || `Plate ${n}`,
		parts: here,
		roles: [...new Set(here.map((p) => p.role))],
		multiColor,
		gramsPerRun,
		gramsSource: weakestGramsSource(infos.map((i) => i.source)),
		gramsApprox: infos.some((i) => i.approx),
		gramsUnknown: infos.flatMap((i) => i.unknown),
		slicerGrams,
		subset,
		pieces,
		startedAt,
		estSeconds,
		estSource: runEst
			? 'slicer'
			: planned.estSeconds
				? planned.estSource === 'manual'
					? 'manual'
					: planned.estSource === 'estimate'
						? 'estimate'
						: planned.estSource === 'learned'
							? 'learned'
							: 'template'
				: null,
		run: jobOnly
			? null
			: multiColor
				? here.length === 1
					? runInfo(view, n, here[0].slug)
					: null
				: runInfo(view, n),
		jobOnly
	};
}

/**
 * The cards of "Now printing", by plate: one per plate with a Printing part on the printer, plus one
 * per plate a live linked printer job names when none of that plate's parts is Printing (a plate
 * logged while its printer was still running, a multi-run plate between runs, a part taken over).
 * A running job is therefore always visible. A job-only card shows the parts the job names.
 */
export function nowPrinting(view: BuildView): NowCard[] {
	// Parts between the runs of a multi-run plate are marked Printing but nothing is on the printer.
	const printing = view.parts.filter(
		(p) => view.state[p.slug]?.status === 'Printing' && !betweenRuns(view, p.slug)
	);
	const byPlate = new Map<number, PartDef[]>();
	for (const p of printing) {
		const pl = shownPlate(view, p.slug);
		if (!pl) continue;
		byPlate.set(pl.number, [...(byPlate.get(pl.number) ?? []), p]);
	}
	const cards = [...byPlate.keys()].map((n) =>
		cardFor(view, plateByNumber(view, n)!, byPlate.get(n)!, false)
	);
	// A live linked job whose plate has no card yet.
	const jobParts = new Map<number, Set<string>>();
	for (const j of view.liveJobPlates ?? []) {
		if (j.plate == null || byPlate.has(j.plate) || !plateByNumber(view, j.plate)) continue;
		const set = jobParts.get(j.plate) ?? new Set<string>();
		for (const s of j.slugs) set.add(s);
		jobParts.set(j.plate, set);
	}
	for (const [n, named] of jobParts) {
		const plate = plateByNumber(view, n)!;
		const mine = plate.parts.filter((s) => named.has(s));
		const slugs = (mine.length ? mine : plate.parts).filter((s) => view.state[s]);
		const here = slugs
			.map((s) => view.parts.find((p) => p.slug === s))
			.filter((p): p is PartDef => !!p);
		cards.push(cardFor(view, plate, here, true));
	}
	return cards.sort((a, b) => a.plate - b.plate);
}
