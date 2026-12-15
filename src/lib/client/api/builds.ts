import type { BuildPhase, BuildView, PartStatus, PrintRunInput } from '#lib/domain/types.ts';
import type { PartSnapshot } from '#lib/domain/logrun.ts';
import { b, call } from './core.ts';

export interface NewBuildInput {
	organizationId: string;
	templateId: string;
	designId?: string | null;
	name: string;
	recipient?: string | null;
	hospital?: string | null;
	deliveryDate?: string | null;
	variantChoices?: Record<string, string>;
}
export const createBuild = (input: NewBuildInput) =>
	call<{ id: string }>('POST', '/api/builds', input).then((r) => r.id);

export const updateBuild = (
	id: string,
	patch: {
		name?: string;
		recipient?: string | null;
		hospital?: string | null;
		deliveryDate?: string | null;
		phase?: BuildPhase;
	}
) => call('PATCH', b(id), patch);
export const deleteBuild = (id: string) => call('DELETE', b(id));
export const moveBuild = (id: string, organizationId: string) =>
	call('POST', `${b(id)}/move`, { organizationId });

/** Choose a variant option (group key, option key) for a build. */
export const setVariant = (id: string, group: string, option: string) =>
	call('PATCH', `${b(id)}/variants`, { group, option });

/** Mark parts "Not printing" (`skip: true`) or bring them back (`false`). */
export const skipPartsApi = (id: string, slugs: string[], skip: boolean) =>
	call('POST', `${b(id)}/parts/skip`, { slugs, skip });

/**
 * Set which pieces of a part are on which plate (`assignment`: plate number to piece indexes, over
 * every plate holding the part), or `null` to clear it (the whole part on every plate again).
 */
export const setPartPiecesApi = (
	id: string,
	slug: string,
	assignment: Record<number, number[]> | null
) => call('POST', `${b(id)}/plates/pieces`, { slug, assignment });

export const setPartStatus = (id: string, slug: string, status: PartStatus, printedOn?: string) =>
	call('POST', `${b(id)}/parts/${encodeURIComponent(slug)}/status`, {
		status,
		...(printedOn ? { printedOn } : {})
	});
export const updatePart = (
	id: string,
	slug: string,
	patch: {
		/** The whole tick map (older clients). Prefer `comp`: a stale map overwrites other ticks. */
		comps?: Record<string, boolean>;
		/** One piece ticked or unticked; the server merges it into the part's current ticks. */
		comp?: { index: number; on: boolean };
		assigneeUserId?: string | null;
		/** Grams for the whole part, all copies (send on its own). null clears. */
		manualGrams?: number | null;
	}
) => call('PATCH', `${b(id)}/parts/${encodeURIComponent(slug)}`, patch);

/**
 * A Partial's per-part results: the parts that printed OK become a Success run, the rest a Failed
 * run (grams of each half; hours and run time split by the parts' estimated grams).
 */
export interface PartialSplitBody {
	keptSlugs: string[];
	keptGrams: number | null;
	lostGrams: number | null;
}
/**
 * Logs a run; with `split` (result Partial) two runs are made. `id` is the printed one, `ids` all of them.
 * With `comps` (and `partSlug`, no `partSlugs`; Success or Failed) it is a print of those pieces of the part.
 */
export const logRun = (id: string, input: PrintRunInput & { split?: PartialSplitBody }) =>
	call<{ id: string; ids?: string[] }>('POST', `${b(id)}/runs`, input).then((r) => ({
		id: r.id,
		ids: r.ids ?? [r.id]
	}));
export const deleteRun = (id: string, runId: string, { recompute = true } = {}) =>
	call('DELETE', `${b(id)}/runs/${encodeURIComponent(runId)}${recompute ? '' : '?recompute=0'}`);

/** In `slicerByPart`, a null value clears that part's entry. */
export const updatePlate = (
	id: string,
	number: number,
	patch: {
		slicerGrams?: number | null;
		slicerByPart?: Record<string, number | null>;
		/** Seconds per run typed by hand; overrides the file's time. null clears. */
		manualEstSeconds?: number | null;
	}
) => call('PATCH', `${b(id)}/plates/${number}`, patch);

/** Set how many prints a plate takes. Totals stay; per-print time and grams are re-split (server). */
export const setPlateRuns = (id: string, number: number, runs: number) =>
	call('PATCH', `${b(id)}/plates/${number}`, { runs });

export const updateFilament = (
	id: string,
	role: string,
	patch: { spools?: number; name?: string; hex?: string; material?: string }
) => call('PATCH', `${b(id)}/filaments/${encodeURIComponent(role)}`, patch);

/** Add a spool to a color's stock (kg 0.01 to 99, optional note up to 200 characters). Returns the add's id. */
export const addSpool = (id: string, role: string, body: { kg: number; note?: string }) =>
	call<{ id: string }>('POST', `${b(id)}/filaments/${encodeURIComponent(role)}/stock`, body).then(
		(r) => r.id
	);
/** Mark a color not on hand (the planner skips prints that need it), with an optional 'YYYY-MM-DD' it is back; or on hand again. */
export const setFilamentOnHand = (
	id: string,
	role: string,
	body: { notOnHand: boolean; backOn?: string | null }
) => call('PUT', `${b(id)}/filaments/${encodeURIComponent(role)}/on-hand`, body);
/** Remove one earlier add from a color's stock. */
export const removeSpoolAdd = (id: string, role: string, addId: string) =>
	call(
		'DELETE',
		`${b(id)}/filaments/${encodeURIComponent(role)}/stock/${encodeURIComponent(addId)}`
	);

/** Generic printing action (start | stop | setStart | setEstimate). `seconds` undefined/null clears the estimate. */
export const printing = (
	id: string,
	body: {
		action: 'start' | 'stop' | 'setStart' | 'setEstimate' | 'setPieces';
		slugs: string[];
		/** `setPieces` only (the tires, already printing): how many of the pieces still to print are on this print. */
		count?: number;
		when?: string;
		seconds?: number | null;
		/** `start` only: the printer's name, kept in the activity row ("put Plate 3 on Garage printer"). */
		printer?: string;
		/**
		 * `start` only, with exactly one slug: indexes of the pieces (`PartDef.components`) of that part that
		 * are on this print ("Print some pieces…"). Distinct, unticked, fewer than all of them; every piece
		 * still to print is the same as leaving it out.
		 */
		comps?: number[];
		/**
		 * `start` only: the plate being started. A part split over plates (its pieces recorded per plate)
		 * prints only that plate's pieces; refused while another plate of the same part is on a printer.
		 */
		plateNumber?: number;
	}
) => call('POST', `${b(id)}/printing`, body);

/** Fresh BuildView from the server. */
export const getView = (id: string) => call<BuildView>('GET', `${b(id)}/view`);

/** Delete a run and restore the affected parts to `parts` (their state before the run was logged). */
/** Undo a just-logged run; pass `runIds` (from `logRun`) to remove both runs of a split Partial. */
export const undoRun = (id: string, runId: string, parts: PartSnapshot[], runIds?: string[]) =>
	call('POST', `${b(id)}/runs/${encodeURIComponent(runId)}/undo`, {
		parts,
		...(runIds && runIds.length > 1 ? { runIds } : {})
	});

/** Correct a past print log; changing result, part or date re-derives the affected parts' statuses. */
export const updateRun = (
	id: string,
	runId: string,
	patch: {
		date?: string;
		result?: PrintRunInput['result'];
		grams?: number | null;
		hours?: number | null;
		note?: string;
		printer?: string | null;
		partSlug?: string | null;
	}
) => call('PATCH', `${b(id)}/runs/${encodeURIComponent(runId)}`, patch);
