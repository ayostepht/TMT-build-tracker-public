import type { StockEntry } from '#lib/domain/plan-input.ts';
import type { MoveIssue, MoveTarget } from '#lib/domain/plan-move.ts';
import type { PlanUnit } from '#lib/domain/planner.ts';
import type { PrinterPrefs } from '#lib/domain/printer-prefs.ts';
import type { PrinterSchedule } from '#lib/domain/schedule-windows.ts';
import type { ConnectionOptionView } from '#lib/printers/connection-options.ts';
import type {
	PrinterExpectedView,
	PrinterJobView,
	PrinterKind,
	PrinterPublic,
	PrinterStatus
} from '#lib/printers/status.ts';
import type {
	ApplyMode,
	ApplyPreview,
	KeptStockSlot,
	SkippedSlot
} from '#lib/domain/design-apply.ts';
import type { BuildPhase, BuildView, PartStatus, PrintRunInput } from '#lib/domain/types.ts';
import type { ThreeMfPlate, ThreeMfSummary } from '#lib/domain/threemf.ts';
import type { PartSnapshot } from '#lib/domain/logrun.ts';
import { clearPrivateCaches } from './private-caches.ts';
import { prepareThreeMfBody } from './threemf-slim.ts';

/**
 * A failed API call. `message` is the server's `error` text (so `catch (e) { e.message }` keeps
 * working); `status` is the HTTP status, `code` the JSON body's `code` (e.g. 'build-started') and
 * `body` the whole parsed JSON body ({} when the body was not JSON).
 */
export class ApiError extends Error {
	status: number;
	code: string | null;
	body: Record<string, unknown>;
	constructor(message: string, status: number, body: Record<string, unknown> = {}) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.code = typeof body.code === 'string' ? body.code : null;
		this.body = body;
	}
}

async function call<T = Record<string, never>>(
	method: string,
	url: string,
	body?: unknown
): Promise<T> {
	const res = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	let data: { error?: string } & Record<string, unknown> = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	// The session is gone: drop cached private kit models (fire and forget, never throws).
	if (res.status === 401 && url.startsWith('/api/')) void clearPrivateCaches();
	if (!res.ok)
		throw new ApiError(
			typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
			res.status,
			data
		);
	return data as T;
}

const b = (id: string) => `/api/builds/${encodeURIComponent(id)}`;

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

export const startPrinting = (id: string, slugs: string[]) =>
	call('POST', `${b(id)}/printing`, { action: 'start', slugs });
export const stopPrinting = (id: string, slugs: string[]) =>
	call('POST', `${b(id)}/printing`, { action: 'stop', slugs });
export const setPrintStart = (id: string, slugs: string[], when: Date | string) =>
	call('POST', `${b(id)}/printing`, {
		action: 'setStart',
		slugs,
		when: typeof when === 'string' ? when : when.toISOString()
	});
export const setRunEstimate = (id: string, slugs: string[], seconds: number | null) =>
	call('POST', `${b(id)}/printing`, { action: 'setEstimate', slugs, seconds });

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

// ---- Design tab and shareable designs

export interface DesignRoleInput {
	key?: string;
	name: string;
	material: string;
	hex: string;
}

/** A slot's filament as a palette writes it. */
export interface PaletteSlotInput {
	name: string;
	material: string;
	hex: string;
}

/**
 * Edit a build's colors in one call: move parts between slots, add a slot, apply a palette (`reset`: unlocked
 * parts go back to their kit slot, locked ones keep their color), "Lock part color" on/off, or remove a slot
 * (`replaceWith` is required while parts use it; `removeRoles` drops unused ones, e.g. Undo of an auto-added slot).
 */
export const setBuildDesign = (
	id: string,
	patch: {
		partRoles?: Record<string, string>;
		addRole?: DesignRoleInput;
		palette?: { label: string; slots: Record<string, PaletteSlotInput>; reset?: boolean };
		lock?: { slugs: string[]; locked: boolean };
		removeRole?: string;
		replaceWith?: string;
		removeRoles?: string[];
		/** Needed with `palette.reset` on a build that has started printing (else 409 `build-started`). */
		confirm?: boolean;
	}
) => call('PATCH', `${b(id)}/design`, patch);

export const createDesign = (input: { buildId: string; name: string }) =>
	call<{ id: string; slug: string }>('POST', '/api/designs', input);

export const updateDesignMeta = (id: string, patch: { name?: string }) =>
	call('PATCH', `/api/designs/${encodeURIComponent(id)}`, patch);

export const deleteDesign = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}`);

// ---- Shared design gallery

/** List a design you wrote in the shared gallery (every signed-in user can then see and use it). */
export const shareDesign = (id: string) =>
	call('POST', `/api/designs/${encodeURIComponent(id)}/share`);

/** Take a design out of the gallery (the author, or a site admin hiding it). Copies stay. */
export const unshareDesign = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}/share`);

/** Site admin: let the author share a design again after it was hidden from the gallery. */
export const allowGallerySharing = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}/gallery-hide`);

/** "Use this design": save a private copy of a gallery design as your own. */
export const copyGalleryDesign = (id: string) =>
	call<{ id: string; slug: string }>('POST', `/api/designs/${encodeURIComponent(id)}/copy`);

export interface DesignListItem {
	id: string;
	name: string;
	authorName?: string | null;
	mine: boolean;
	roles: { key: string; hex: string }[];
}

/** Saved and shared designs that fit a kit template. */
export const listDesigns = (templateId: string) =>
	call<{ designs: DesignListItem[] }>(
		'GET',
		`/api/designs?templateId=${encodeURIComponent(templateId)}`
	);

export interface ApplyDesignResult {
	/** Slots whose filament changed ("Colors only"). */
	changed?: number;
	skipped?: SkippedSlot[];
	keptStock?: KeptStockSlot[];
}

/**
 * Apply a saved design to a build. A build that has started needs `mode` (else `ApiError` 409 code
 * 'build-started'); `full` there also needs `confirm`.
 */
export const applyDesign = (
	id: string,
	buildId: string,
	opts: { mode?: ApplyMode; confirm?: boolean } = {}
) =>
	call<ApplyDesignResult>('POST', `/api/designs/${encodeURIComponent(id)}/apply`, {
		buildId,
		...opts
	});

/** Dry run for the started-build dialog: what "Colors only" would do, whether full is allowed. Writes nothing. */
export const previewApplyDesign = (id: string, buildId: string) =>
	call<ApplyPreview>('POST', `/api/designs/${encodeURIComponent(id)}/apply`, {
		buildId,
		dryRun: true
	});

/** Upload the PNG preview of a design you wrote (up to 2 MB). */
export async function uploadDesignSnapshot(id: string, png: Blob): Promise<void> {
	const res = await fetch(`/api/designs/${encodeURIComponent(id)}/snapshot`, {
		method: 'PUT',
		headers: { 'content-type': 'image/png' },
		body: png
	});
	if (!res.ok) {
		let msg = `Request failed (${res.status})`;
		try {
			msg = ((await res.json()) as { error?: string }).error ?? msg;
		} catch {
			/* non-JSON error body */
		}
		throw new Error(msg);
	}
}

// ---- Plate layouts and slicer uploads (milestone 5)

export interface PlateLayoutInfo {
	key: string;
	name: string;
	printerNote: string;
	isDefault: boolean;
	plateCount: number;
}
export const templatePlateLayouts = (templateId: string) =>
	call<{ layouts: PlateLayoutInfo[] }>(
		'GET',
		`/api/templates/${encodeURIComponent(templateId)}/plate-layouts`
	).then((r) => r.layouts);
export const buildPlateLayouts = (buildId: string) =>
	call<{ layouts: PlateLayoutInfo[]; current: string | null }>(
		'GET',
		`${b(buildId)}/plates/layouts`
	);
/** `confirm` answers the "this build has started" / "print logs will be converted" prompt (409 `build-started`). */
export const setPlateLayout = (buildId: string, key: string, confirm = false) =>
	call<{ plates: number; convertedRuns: number }>('POST', `${b(buildId)}/plates/layout`, {
		key,
		convertRuns: confirm,
		confirm
	});

export type UploadedPlate = Omit<ThreeMfPlate, 'thumbnail'> & { hasThumbnail: boolean };
export interface UploadSuggestionsDto {
	matches: Record<string, { slug: string | null; confidence: number; reason: string }>;
	mapping: Record<string, string | null>;
	filamentMap: Record<string, string | null>;
	variantChoices: Record<string, string>;
	/** Groups of parts that share a source object (twins), every template part. */
	twinGroups: string[][];
}
export interface UploadResult {
	uploadId: string;
	summary: Omit<ThreeMfSummary, 'plates'> & { plates: UploadedPlate[] };
	suggestions: UploadSuggestionsDto;
}

/**
 * Streams the file to the server (raw body, so large files and progress work). A file over the
 * server's limit is first slimmed and measured on this device (`prepareThreeMfBody`, `onReading`
 * reports that phase); only the slim file is sent, with the original name.
 */
export async function uploadThreeMf(
	buildId: string,
	file: File,
	onProgress?: (fraction: number) => void,
	onReading?: (fraction: number) => void
): Promise<UploadResult> {
	const body = await prepareThreeMfBody(file, { measure: true, onReading });
	return sendRaw<UploadResult>({
		url: `${b(buildId)}/plates/upload?name=${encodeURIComponent(file.name)}`,
		body,
		contentType: 'application/octet-stream',
		onProgress,
		tooLarge: 'The file is too large for this server'
	});
}
export const applyPlateUpload = (
	buildId: string,
	uploadId: string,
	body: {
		mapping: Record<string, string | null>;
		filamentMap: Record<string, string | null>;
		variantChoices?: Record<string, string>;
		convertRuns?: boolean;
		/** Answers the 409 `build-started` prompt (the build has started printing). */
		confirm?: boolean;
		/** 'plates' (default): the file's plates become the build's plates. 'template': keep my plates, learn per-part data. */
		mode?: 'plates' | 'template' | 'printer';
		/** 'printer' mode: the workspace printer the file was sliced for (404 for a foreign one). */
		printerId?: string;
		/** 'printer' mode: also use the figures for the workspace's other printers of the same model. */
		alsoSameModel?: boolean;
		/** Template mode: arrange the plates for the build's printer right away with the learned data. */
		arrange?: boolean;
		/** Object keys whose twins are not added: the object stays on the one part it is mapped to. */
		single?: Record<string, boolean>;
		/**
		 * "plates" mode: plate number -> part slug -> piece indexes (into the part's components) for a part that
		 * sits on two or more of the new plates. Every piece on exactly one plate (400 with the reason otherwise).
		 * "template" mode: only parts the maker confirmed, on all the plates that hold them; nothing sent = nothing recorded.
		 */
		partPieces?: Record<number, Record<string, number[]>>;
	}
) =>
	call<{
		plates: number;
		skipped: number;
		convertedRuns: number;
		mode: 'plates' | 'template' | 'printer';
		learned: number;
		arranged: boolean;
		twinPlates: { plate: number; parts: string[]; runsPerPart: number; totalRuns: number }[];
		warnings: string[];
		/** Plates of custom parts written at their file number ('plates') or updated in place ('template'). */
		customPlates: number;
		/** 'template': uploaded plates that took their own file plate's time and grams. */
		ownFigurePlates?: number;
		/** 'template': parts whose pieces per plate were recorded with this apply (the maker confirmed them). */
		pieceParts?: number;
		/** 'printer': what became figures of which plate, and the file plates left out. */
		printerFigures?: {
			printer: string;
			printerId: string;
			also: string[];
			matched: { file: number; plate: number; estSeconds: number | null; grams: number | null }[];
			unmatched: number[];
		};
	}>('POST', `${b(buildId)}/plates/upload/${encodeURIComponent(uploadId)}/apply`, body);
/** Forget the per-part data learned from a sliced file (plates stay). */
export const forgetPrintTemplate = (buildId: string) =>
	call<{ removed: number }>('DELETE', `${b(buildId)}/print-template`);
/** Add a parsed upload as a custom piece (an accessory or beta replacement) instead of replacing the plates. */
export const addCustomPiece = (
	buildId: string,
	uploadId: string,
	body: {
		name: string;
		/** File plate numbers to add (default: all). */
		plates?: number[];
		/** Prints per file plate number, 1 to 20. */
		runs?: Record<string, number>;
		/** Print time the maker typed, per file plate number, whole seconds (1 to 30 days). */
		times?: Record<string, number>;
		/** Grams per print the maker typed, per file plate number. */
		grams?: Record<string, number>;
		/** 3MF filament slot (as a string) → build colour key. */
		filamentMap?: Record<string, string>;
		/** File slots set to "Not used in this build": their grams are dropped (at least one kept per plate). */
		ignore?: string[];
		/** Colour of an unsliced file's part. */
		role?: string;
		/** Kit part slugs the piece replaces (they are marked Not printing). */
		replaces?: string[];
	}
) =>
	call<{ pieceId: string; plates: number[]; skipped: string[] }>(
		'POST',
		`${b(buildId)}/plates/upload/${encodeURIComponent(uploadId)}/custom`,
		body
	);
/** Remove a custom piece; `restore` also brings back the kit parts it replaced. */
export const removeCustomPiece = (buildId: string, pieceId: string, restore = false) =>
	call<{ restored: string[] }>(
		'DELETE',
		`${b(buildId)}/custom-pieces/${encodeURIComponent(pieceId)}${restore ? '?restore=1' : ''}`
	);
/** Rename a custom piece of a build (its parts and plates follow). */
export const renameCustomPiece = (buildId: string, pieceId: string, name: string) =>
	call<{ name: string }>('PATCH', `${b(buildId)}/custom-pieces/${encodeURIComponent(pieceId)}`, {
		name
	});
/**
 * Change the color(s) of a custom piece's parts: `roles[partSlug][currentRole] = newRole` (build filament keys;
 * a multi-color part has one entry per role). Answers the changes made (empty when nothing changed).
 */
export const recolorCustomPiece = (
	buildId: string,
	pieceId: string,
	roles: Record<string, Record<string, string>>
) =>
	call<{ changes: { part: string; from: string; to: string }[] }>(
		'PATCH',
		`${b(buildId)}/custom-pieces/${encodeURIComponent(pieceId)}`,
		{ roles }
	);
/** A saved custom part of a workspace (per-plate summaries; never the file). */
export interface LibraryPiece {
	id: string;
	name: string;
	fileName: string | null;
	sliced: boolean;
	templateId: string | null;
	replaces: string[];
	plates: {
		/** 0-based position, what `updateLibraryPiece` `plates[].index` means. */
		index: number;
		name: string;
		estSeconds: number | null;
		grams: number | null;
		role: string;
		runs: number;
		/** Grams per print by kit role key (empty when the part has no per-color grams). */
		filamentGrams: Record<string, number>;
	}[];
	isDefault: boolean;
	/** All prints of all plates. */
	totalSeconds: number;
	totalGrams: number;
}
/** The workspace's saved custom parts (members). */
export const listCustomLibrary = (organizationId: string) =>
	call<{
		pieces: LibraryPiece[];
		/** The default kit: for labelling `role` and `replaces` in a form. */
		template: {
			templateId: string;
			name: string;
			roles: { key: string; name: string; material: string; hex: string }[];
			parts: { slug: string; name: string; section: string }[];
		};
	}>('GET', `/api/custom-library?organizationId=${encodeURIComponent(organizationId)}`);
/** Save a custom piece of a build for new builds of the workspace (idempotent). */
export const saveCustomPieceToLibrary = (buildId: string, pieceId: string, isDefault = false) =>
	call<{ piece: LibraryPiece }>('POST', '/api/custom-library', { buildId, pieceId, isDefault });
/** Edit a saved part: name, "add to every new build automatically", replaced kit parts, plates. */
export const updateLibraryPiece = (
	organizationId: string,
	id: string,
	body: {
		name?: string;
		isDefault?: boolean;
		/** Kit part slugs it replaces (of its kit, at most 60); `[]` clears. */
		replaces?: string[];
		plates?: {
			/** 0-based position in the saved part. */
			index: number;
			name?: string;
			/** 1 to 20. */
			runs?: number;
			/** Seconds per print (1 to 30 days); `null` clears. */
			estSeconds?: number | null;
			/** Grams per print; `null` clears. */
			grams?: number | null;
			/** Move a single-color plate to this kit role. */
			role?: string;
			/** Re-key colors: { current role: new role } (equal targets merge). Not with `role`. */
			roles?: Record<string, string>;
		}[];
	}
) =>
	call<{ piece: LibraryPiece }>('PATCH', `/api/custom-library/${encodeURIComponent(id)}`, {
		organizationId,
		...body
	});
/** What `inspectCustomPartFile` answers: the numbers and filament slots of a 3MF, nothing else. */
export interface InspectedFile {
	fileName: string;
	sliced: boolean;
	printer: string | null;
	warnings: string[];
	filaments: { slot: string; name?: string; material: string; color: string | null }[];
	plates: {
		index: number;
		name: string;
		estSeconds: number | null;
		grams: number | null;
		runsHint: number;
		/** Grams per file slot. */
		filamentGrams: Record<string, number>;
		filaments: {
			slot: string;
			name?: string;
			material: string;
			color: string | null;
			grams: number;
		}[];
	}[];
}
/**
 * Reads a 3MF for the add-a-saved-part form; the file is not kept. Raw body, with progress. A file
 * over the server's limit is slimmed on this device first (only plate totals are needed here, so the
 * G-code is not measured).
 */
export async function inspectCustomPartFile(
	organizationId: string,
	file: File,
	onProgress?: (fraction: number) => void,
	onReading?: (fraction: number) => void
): Promise<InspectedFile> {
	const body = await prepareThreeMfBody(file, { measure: false, onReading });
	return sendRaw<InspectedFile>({
		url: `/api/custom-library/inspect?organizationId=${encodeURIComponent(organizationId)}&name=${encodeURIComponent(file.name)}`,
		body,
		contentType: 'application/octet-stream',
		onProgress,
		tooLarge: 'The file is too large for this server'
	});
}
/** What a saved part is made of, by hand: see `POST /api/custom-library`. */
export interface NewLibraryPiece {
	name: string;
	fileName?: string | null;
	sliced?: boolean;
	isDefault?: boolean;
	/** Default: the built-in kit (`CustomLibraryList.template.templateId`). */
	templateId?: string | null;
	/** Part slugs of the kit it replaces (at most 60). */
	replaces?: string[];
	plates: {
		name?: string;
		/** Seconds per print, 1 to 30 days. */
		estSeconds?: number | null;
		/** Grams per print, above 0, at most 20000. */
		grams?: number | null;
		/** A filament role key of the kit. */
		role: string;
		/** 1 to 20. */
		runs?: number;
		/** Grams per role key; scaled to `grams` when both are given. */
		filamentGrams?: Record<string, number>;
	}[];
}
/** Create a saved part without a build (editors). */
export const createLibraryPiece = (organizationId: string, input: NewLibraryPiece) =>
	call<{ piece: LibraryPiece }>('POST', '/api/custom-library', { organizationId, ...input });
/** Overwrite a saved part from a build's linked custom piece as it is now (editors). */
export const refreshLibraryPiece = (
	organizationId: string,
	id: string,
	buildId: string,
	pieceId: string
) =>
	call<{ piece: LibraryPiece }>('POST', `/api/custom-library/${encodeURIComponent(id)}/refresh`, {
		organizationId,
		buildId,
		pieceId
	});
/** Delete a saved part; builds keep the pieces they already have. */
export const deleteLibraryPiece = (organizationId: string, id: string) =>
	call(
		'DELETE',
		`/api/custom-library/${encodeURIComponent(id)}?organizationId=${encodeURIComponent(organizationId)}`
	);
/**
 * Add a saved part to a build. `replaces` (kit part slugs of the build) replaces the saved part's own list for
 * this add (`[]` skips nothing); leave it out for the saved settings. `already: true` when the build has it.
 */
export const applyLibraryPiece = (buildId: string, libraryId: string, replaces?: string[]) =>
	call<{ pieceId: string; plates: number[]; skipped: string[] } | { already: true }>(
		'POST',
		`${b(buildId)}/custom-pieces`,
		replaces ? { libraryId, replaces } : { libraryId }
	);
export const discardPlateUpload = (buildId: string, uploadId: string) =>
	call('DELETE', `${b(buildId)}/plates/upload/${encodeURIComponent(uploadId)}`);
export const plateThumbnailUrl = (buildId: string, number: number, v = '') =>
	`${b(buildId)}/plates/${number}/thumbnail${v ? `?v=${encodeURIComponent(v)}` : ''}`;
export const uploadThumbnailUrl = (buildId: string, uploadId: string, number: number) =>
	`${b(buildId)}/plates/upload/${encodeURIComponent(uploadId)}/thumbnail/${number}`;

// ---- 3D model admin (site admin only) --------------------------------------------

export interface ModelJobInfo {
	id: string;
	status: 'queued' | 'running' | 'done' | 'failed';
	progress: number;
	message: string;
	report: {
		file: string;
		slug: string | null;
		slugs?: string[];
		status: 'ok' | 'missing' | 'failed' | 'skipped' | 'unknown';
		triangles?: number;
		ms?: number;
		error?: string;
		detail?: string;
	}[];
	createdAt: string;
	finishedAt: string | null;
}

const tpl = (id: string) => `/api/templates/${encodeURIComponent(id)}`;

/** Upload a raw file as the request body with upload progress (fetch cannot report it). */
const uploadFile = <T>(
	url: string,
	file: File,
	contentType: string,
	onProgress?: (fraction: number) => void,
	answer?: { answerMs: number; answerMessage: string }
) =>
	sendRaw<T>({
		url,
		body: file,
		contentType,
		onProgress,
		...answer,
		tooLarge: 'The file is too large for the server (see BODY_SIZE_LIMIT in the README)'
	});

/** No byte sent for this long: the upload is cancelled with a message (a refused body can leave the browser stuck). */
export const UPLOAD_STALL_MS = 90_000;
/** After the last byte went out, the server may scan G-code for minutes; give up after this. */
export const UPLOAD_ANSWER_MS = 6 * 60_000;
/** The print-geometry import runs inside the request (a large kit takes many minutes), so it may answer late. */
export const GEOMETRY_IMPORT_ANSWER_MS = 30 * 60_000;

/**
 * POST a raw body with progress. Never hangs silently: no progress for `UPLOAD_STALL_MS`, no answer
 * for `UPLOAD_ANSWER_MS` after the last byte, a network error, an abort or a timeout each reject with
 * a sentence. The server's own message is used for any error response.
 */
export function sendRaw<T>(o: {
	url: string;
	body: Blob;
	contentType: string;
	onProgress?: (fraction: number) => void;
	/** Message for a 413 without a server message. */
	tooLarge: string;
	stallMs?: number;
	answerMs?: number;
	/** Sentence for the answer timeout; defaults to the generic one. */
	answerMessage?: string;
}): Promise<T> {
	const stallMs = o.stallMs ?? UPLOAD_STALL_MS;
	const answerMs = o.answerMs ?? UPLOAD_ANSWER_MS;
	return new Promise<T>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let over = false;
		const finish = (fn: () => void) => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			fn();
		};
		const arm = (ms: number, msg: string) => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				finish(() => reject(new Error(msg)));
				try {
					xhr.abort();
				} catch {
					/* already done */
				}
			}, ms);
		};
		const armStall = () =>
			arm(
				stallMs,
				`The upload stopped moving: no data went out for ${Math.round(stallMs / 1000)} seconds, so it was cancelled. Check the connection and try again.`
			);
		xhr.open('POST', o.url);
		xhr.setRequestHeader('content-type', o.contentType);
		xhr.upload.onprogress = (e) => {
			armStall();
			if (e.lengthComputable) o.onProgress?.(e.loaded / e.total);
		};
		xhr.upload.onload = () =>
			arm(
				answerMs,
				o.answerMessage ?? 'The server took too long to answer. Try again in a few minutes.'
			);
		xhr.onerror = () =>
			finish(() => reject(new Error('Upload failed. Check the connection and try again.')));
		xhr.onabort = () => finish(() => reject(new Error('The upload was cancelled.')));
		xhr.ontimeout = () =>
			finish(() => reject(new Error('The upload timed out. Check the connection and try again.')));
		xhr.onload = () =>
			finish(() => {
				let data: { error?: string } & Record<string, unknown> = {};
				try {
					data = JSON.parse(xhr.responseText);
				} catch {
					/* non-JSON body, e.g. a proxy error page */
				}
				if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
				else
					reject(
						new Error(
							data.error ?? (xhr.status === 413 ? o.tooLarge : `Upload failed (${xhr.status})`)
						)
					);
			});
		armStall();
		xhr.send(o.body);
	});
}

export const uploadStepZip = (
	templateId: string,
	file: File,
	onProgress?: (fraction: number) => void
) =>
	uploadFile<{ jobId: string }>(
		`${tpl(templateId)}/model?name=${encodeURIComponent(file.name)}`,
		file,
		'application/zip',
		onProgress
	).then((r) => r.jobId);

export const getModelJob = (templateId: string, jobId: string) =>
	call<{ job: ModelJobInfo }>(
		'GET',
		`${tpl(templateId)}/model/jobs/${encodeURIComponent(jobId)}`
	).then((r) => r.job);

export const savePlacement = (
	templateId: string,
	slug: string,
	patch: { matrix?: number[]; instances?: number[][]; placed?: boolean }
) =>
	call<{ placement: import('#lib/domain/types.ts').PartPlacement }>(
		'PATCH',
		`${tpl(templateId)}/placements/${encodeURIComponent(slug)}`,
		patch
	).then((r) => r.placement);

// ---- printer-aware plate planner

/** Set (or clear with null) the printer a build is planned for. */
export const setPrinter = (
	id: string,
	printer: import('#lib/domain/types.ts').BuildPrinter | null
) => call('PATCH', `${b(id)}/printer`, { printer });

/**
 * Pin plates to a workspace printer (`printerId` set; `pinned: false` or `printerId: null` takes the pin off).
 * Only pins are saved: a plate with no pin goes where the live plan puts it. Nothing is sent to a printer.
 */
export const assignPlanned = (id: string, plates: number[], printerId: string | null) =>
	call('PUT', `${b(id)}/plan/assign`, { plates, printerId });

/** Pin plates to a printer (the planner may not move them), or unpin with `pinned: false`. */
export const pinPlanned = (id: string, plates: number[], printerId: string, pinned = true) =>
	call('PUT', `${b(id)}/plan/assign`, { plates, printerId, pinned });

// ---- print planner: manual moves (pin and re-flow), see the header of domain/planner.ts

/** What the move/swap calls answer: the warnings the maker confirmed with `confirm: true` (empty without any). */
export interface MoveOutcome {
	warnings: MoveIssue[];
}

/**
 * Move a plate by hand: pin it to `printerId` and to its place in that printer's queue (`after` = the unit it
 * prints after, null = next; `moveTarget()` in domain/plan-move.ts turns "position N" into it). Editors and
 * owners. Refused with an `ApiError`: status 400 / code 'move-refused' (the printer cannot print it) or status
 * 409 / code 'move-needs-confirm' (warnings: ask, then call again with `confirm: true`); both carry
 * `error.body.issues` (`moveIssues(e)` reads them).
 */
export const movePlan = (id: string, move: { plate: number } & MoveTarget, confirm = false) =>
	call<MoveOutcome>('POST', `${b(id)}/plan/move`, {
		plate: move.plate,
		printerId: move.printerId,
		after: move.after,
		...(confirm ? { confirm: true } : {})
	});

/** Take the pin and manual place off plates: the live plan decides their printer again. */
export const unpinPlan = (id: string, plates: number[]) =>
	call('POST', `${b(id)}/plan/unpin`, { plates });

/**
 * Swap two plates (`b` may be a plate of another build of the workspace: `buildId`). `a` and `b` are each
 * plate's NEW printer and place; `swapTargets()` in domain/plan-move.ts makes them (each takes the other's).
 * Same errors and `confirm` as `movePlan`; a refusal changes nothing.
 */
export const swapPlan = (
	id: string,
	a: { plate: number } & MoveTarget,
	other: { buildId?: string; plate: number } & MoveTarget,
	confirm = false
) =>
	call<MoveOutcome>('POST', `${b(id)}/plan/swap`, {
		a,
		b: other,
		...(confirm ? { confirm: true } : {})
	});

/** The refusal or warnings of a failed move/swap call: `kind` 'refused' (hard) or 'confirm' (soft); null for any other error. */
export function moveIssues(
	e: unknown
): { kind: 'refused' | 'confirm'; issues: MoveIssue[] } | null {
	if (!(e instanceof ApiError) || (e.code !== 'move-refused' && e.code !== 'move-needs-confirm'))
		return null;
	const issues = Array.isArray(e.body.issues) ? (e.body.issues as MoveIssue[]) : [];
	return { kind: e.code === 'move-refused' ? 'refused' : 'confirm', issues };
}

/**
 * Save one printer's soft preferences ("prefer TPU on this one"); `null` or empty lists clear them. The hours,
 * overrides, slots and TPU of its schedule are not touched. `tz` (an IANA zone) is only needed for a printer
 * with no schedule yet. Editors and owners; answers `{ schedule, prefer }` as stored.
 */
export const putPrinterPrefs = (printerId: string, prefer: PrinterPrefs | null, tz?: string) =>
	call<{ schedule: PrinterSchedule | null; prefer: PrinterPrefs | null }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule/prefer`,
		{ prefer, ...(tz ? { tz } : {}) }
	);

/** Type a plate's time (seconds) and/or grams on one workspace printer; `seconds: null` clears it. Allowed while printing. */
export const setPrinterTime = (
	id: string,
	plate: number,
	printerId: string,
	figure: { seconds?: number | null; grams?: number | null }
) => call('PUT', `${b(id)}/plates/${plate}/printer-time`, { printerId, ...figure });

/** Arrange the build's plates for its printer; `confirm` answers the 409 `build-started` prompt (also converts plate logs). */
export const arrangePlates = (id: string, confirm = false) =>
	call<{
		plates: number;
		convertedRuns: number;
		warnings: import('#lib/domain/arrange.ts').ArrangeWarning[];
	}>('POST', `${b(id)}/plates/arrange`, { convertRuns: confirm, confirm });

export type ArrangementDto = import('#lib/domain/arrange.ts').ArrangementInfo;
export const getArrangement = (id: string) => call<ArrangementDto>('GET', `${b(id)}/arrangement`);

// ---- print geometry (site admin, kit page)

export interface PrintGeometryRow {
	slug: string;
	/** 'seed' (numbers from the kit data) or the import's note. */
	source: string;
	w: number;
	d: number;
	h: number;
	pieces: number;
	copies: number;
	hasMesh: boolean;
	settings: Record<string, string>;
	paintedFaces: number;
	updatedAt: string;
}
export interface PrintGeometryImportResult {
	imported: number;
	report: { file: string; matched: number; unmatched: string[]; warnings: string[]; ms: number }[];
}
export const listPrintGeometry = (templateId: string) =>
	call<{ rows: PrintGeometryRow[] }>('GET', `${tpl(templateId)}/print-geometry`).then(
		(r) => r.rows
	);
export const uploadPrintGeometry = (
	templateId: string,
	file: File,
	onProgress?: (fraction: number) => void
) =>
	uploadFile<PrintGeometryImportResult>(
		`${tpl(templateId)}/print-geometry?name=${encodeURIComponent(file.name)}`,
		file,
		'application/octet-stream',
		onProgress,
		{
			answerMs: GEOMETRY_IMPORT_ANSWER_MS,
			answerMessage:
				'The server has not answered yet. The import may still be finishing on the server: reload the kit page to check before trying again.'
		}
	);

// ---- 3MF export for a slicer

export type ExportPreviewDto = import('#lib/domain/export-types.ts').ExportPreview;
export type ExportFlavor = import('#lib/domain/export-types.ts').Flavor;

function exportQuery(flavor: ExportFlavor, plates?: number[]) {
	const q = new URLSearchParams({ flavor });
	if (plates?.length) q.set('plates', plates.join(','));
	return q.toString();
}
export const exportPreview = (id: string, flavor: ExportFlavor, plates?: number[]) =>
	call<ExportPreviewDto>('GET', `${b(id)}/export/preview?${exportQuery(flavor, plates)}`);
export const exportDownloadUrl = (id: string, flavor: ExportFlavor, plates?: number[]) =>
	`${b(id)}/export.3mf?${exportQuery(flavor, plates)}`;

// ---- assembly, handoff, photos (milestone 6)

/** Tick/untick an assembly item (step key, `<step>:check:<key>` or `<step>:hw:<name>`) or set its note. */
export const setAssemblyItem = (
	id: string,
	itemKey: string,
	patch: { done?: boolean; note?: string }
) => call('PATCH', `${b(id)}/assembly`, { itemKey, ...patch });

export interface HandoffInput {
	recipientName?: string | null;
	organization?: string | null;
	contact?: string | null;
	handedOffOn?: string | null;
	location?: string | null;
	notes?: string;
	safetyChecked?: boolean;
}
export const saveHandoff = (id: string, input: HandoffInput) =>
	call('PATCH', `${b(id)}/handoff`, input);
export const markHandedOff = (id: string, input: HandoffInput = {}) =>
	call('POST', `${b(id)}/handoff`, input);

export const photoUrl = (id: string, photoId: string, thumb = false) =>
	`${b(id)}/photos/${encodeURIComponent(photoId)}${thumb ? '?thumb=1' : ''}`;
export async function uploadPhoto(
	id: string,
	photo: {
		kind: 'progress' | 'finished' | 'handoff';
		file: Blob;
		thumb: Blob | null;
		width: number;
		height: number;
		caption?: string;
	}
): Promise<string> {
	const form = new FormData();
	form.set('kind', photo.kind);
	form.set('caption', photo.caption ?? '');
	form.set('width', String(photo.width));
	form.set('height', String(photo.height));
	form.set('file', photo.file, 'photo');
	if (photo.thumb) form.set('thumb', photo.thumb, 'thumb');
	const res = await fetch(`${b(id)}/photos`, { method: 'POST', body: form });
	let data: { error?: string; id?: string } = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	if (!res.ok || !data.id) throw new Error(data.error ?? `Upload failed (${res.status})`);
	return data.id;
}
export const deletePhoto = (id: string, photoId: string) =>
	call('DELETE', `${b(id)}/photos/${encodeURIComponent(photoId)}`);

// ---- guide import (site admin, kit page)

export interface GuideStatusDto {
	uploaded: number[];
	pages: { page: number; title: string; pdfPage: number | null }[];
}
export const getGuideStatus = (templateId: string) =>
	call<GuideStatusDto>('GET', `${tpl(templateId)}/guide`);
export const guidePageImageUrl = (templateId: string, page: number, version = '') =>
	`${tpl(templateId)}/guide/${page}.webp${version ? `?v=${encodeURIComponent(version)}` : ''}`;
export const uploadedGuidePageUrl = (templateId: string, pdfPage: number, version = '') =>
	`${tpl(templateId)}/guide/pages/${pdfPage}${version ? `?v=${encodeURIComponent(version)}` : ''}`;
export async function uploadGuidePage(templateId: string, pdfPage: number, image: Blob) {
	const res = await fetch(`${tpl(templateId)}/guide/pages/${pdfPage}`, {
		method: 'POST',
		headers: { 'content-type': image.type || 'application/octet-stream' },
		body: image
	});
	let data: { error?: string } = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
}
export const saveGuideMapping = (templateId: string, map: Record<number, number | null>) =>
	call<{ changed: number }>('PUT', `${tpl(templateId)}/guide`, { map });
export const clearGuideImages = (templateId: string) => call('DELETE', `${tpl(templateId)}/guide`);

// ---- printers (milestone 7)

export interface PrinterInput {
	organizationId?: string;
	name?: string;
	kind?: PrinterKind;
	catalogId?: string | null;
	enabled?: boolean;
	cameraEnabled?: boolean;
	/** Only the fields typed; blank clears a stored value, omitted keeps it. */
	secrets?: Record<string, string>;
}
export interface OrgSettingsDto {
	autoLogPrints: boolean;
}

export const listPrinters = (org: string) =>
	call<{
		printers: PrinterPublic[];
		jobs: PrinterJobView[];
		canEdit: boolean;
		autoLogPrints: boolean;
		/** Editors: builds a running job can be linked to, and pending "Confirm X is printing" suggestions. */
		builds: { id: string; name: string }[];
		expected: PrinterExpectedView[];
	}>('GET', `/api/printers?org=${encodeURIComponent(org)}`);
export interface PrinterWorkspace {
	id: string;
	slug: string;
	name: string;
	personal: boolean;
	canEdit: boolean;
	printers: PrinterPublic[];
}
/** Printers of every workspace the user belongs to; `first` (a workspace id) leads. */
export const listMyPrinters = (first?: string) =>
	call<{ workspaces: PrinterWorkspace[] }>(
		'GET',
		`/api/printers/mine${first ? `?first=${encodeURIComponent(first)}` : ''}`
	);
/** The ways a printer can be added. */
export const getPrinterOptions = () =>
	call<{ connectionOptions: ConnectionOptionView[] }>('GET', '/api/printers/options');
export const addPrinter = (org: string, input: PrinterInput) =>
	call<{ printer: PrinterPublic }>('POST', '/api/printers', { ...input, organizationId: org });
export const updatePrinter = (id: string, input: PrinterInput) =>
	call<{ printer: PrinterPublic }>('PATCH', `/api/printers/${encodeURIComponent(id)}`, input);
export const removePrinter = (id: string) =>
	call('DELETE', `/api/printers/${encodeURIComponent(id)}`);
export const testPrinter = (org: string, input: PrinterInput & { id?: string }) =>
	call<{ connected: boolean; status: PrinterStatus | null; message?: string }>(
		'POST',
		'/api/printers/test',
		{ ...input, organizationId: org }
	);
export interface CameraInfo {
	supported: boolean;
	enabled: boolean;
	available: boolean;
	origin: 'default' | 'moonraker' | 'octoprint' | null;
}
export const printerCameraInfo = (printerId: string) =>
	call<CameraInfo>('GET', `/api/printers/${encodeURIComponent(printerId)}/camera`);
export const testPrinterCamera = (org: string, input: PrinterInput & { id?: string }) =>
	call<{ works: boolean; message?: string; image?: string; origin?: string }>(
		'POST',
		'/api/printers/camera-test',
		{ ...input, organizationId: org }
	);
/** Print planner: one printer's "when can someone be here?" schedule; `null` clears it. */
export const getPrinterSchedule = (printerId: string) =>
	call<{ schedule: PrinterSchedule | null; canEdit: boolean }>(
		'GET',
		`/api/printers/${encodeURIComponent(printerId)}/schedule`
	);
export const putPrinterSchedule = (printerId: string, schedule: PrinterSchedule | null) =>
	call<{ schedule: PrinterSchedule | null }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule`,
		{ schedule }
	);
/**
 * Print planner: change one calendar date ('YYYY-MM-DD', in the printer's schedule zone) without resending
 * the schedule. `windows` [] = away all day, a list replaces that date's weekly windows, `null` removes the
 * override. `tz` is only needed for a printer with no schedule yet. `applyToAll` repeats it on every printer
 * in the workspace; `changed` lists the printer ids that changed, `skipped` those that could not take it
 * (no schedule and no `tz`). `schedule` is the addressed printer's schedule afterwards.
 */
export const putScheduleOverride = (
	printerId: string,
	body: {
		date: string;
		windows: { start: string; end: string }[] | null;
		tz?: string;
		applyToAll?: boolean;
	}
) =>
	call<{ schedule: PrinterSchedule | null; changed: string[]; skipped: string[] }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule/override`,
		body
	);
/**
 * Print planner, one shared plan per workspace: the plan units of the workspace's other active builds
 * (`exclude` = the build whose plan this is) with the priority order. `selfPriority` is where `exclude`
 * stands (0 = first); `truncated` says later builds were left out (the server's caps).
 */
export const getWorkspacePlanUnits = (orgId: string, exclude: string) =>
	call<{
		units: PlanUnit[];
		selfPriority: number;
		order: { id: string; name: string; self: boolean }[];
		truncated: boolean;
		stock: StockEntry[];
	}>(
		'GET',
		`/api/workspaces/${encodeURIComponent(orgId)}/plan-units?exclude=${encodeURIComponent(exclude)}`
	);
/** Print planner: save the builds' priority order (build ids, first = gets the printers first). Editors. */
export const putPlanOrder = (orgId: string, order: string[]) =>
	call<{ order: string[] }>('PUT', `/api/workspaces/${encodeURIComponent(orgId)}/plan-order`, {
		order
	});
export const buildPrinterJobs = (buildId: string) =>
	call<{
		organizationId: string;
		jobs: PrinterJobView[];
		printers: PrinterPublic[];
		expected: PrinterExpectedView[];
	}>('GET', `${b(buildId)}/printer-jobs`);
export const jobAction = (
	jobId: string,
	body:
		| {
				action: 'link';
				buildId: string;
				plateNumber: number;
				partSlugs?: string[];
				/** With exactly one slug in `partSlugs`: only these pieces of that part are on the print. */
				comps?: number[];
				/**
				 * The tires ("How many tires in this print?"): the first this many pieces still to print; the
				 * server resolves them. Instead of `comps`; refused once the job's print is logged.
				 */
				count?: number;
		  }
		| { action: 'unlink' | 'dismiss' }
		| {
				action: 'confirm';
				result?: 'Success' | 'Failed' | 'Partial';
				/** With result Partial: which parts printed OK and the grams of each half (see `PartialSplitBody`). */
				split?: PartialSplitBody;
				grams?: number | null;
				hours?: number | null;
				note?: string;
				/** The tires: how many pieces this print covered (the server resolves the first ones still to print). */
				count?: number;
		  }
) =>
	call<{ runId?: string; runIds?: string[] }>(
		'POST',
		`/api/printers/jobs/${encodeURIComponent(jobId)}`,
		body
	);

export const getOrgSettings = (org: string) =>
	call<{ settings: OrgSettingsDto; canEdit: boolean }>(
		'GET',
		`/api/printers/settings?org=${encodeURIComponent(org)}`
	);
export const saveOrgSettings = (org: string, patch: Partial<OrgSettingsDto>) =>
	call<{ settings: OrgSettingsDto }>('PUT', '/api/printers/settings', {
		...patch,
		organizationId: org
	});
export const expectOnPrinter = (
	printerId: string,
	buildId: string,
	plateNumber: number,
	partSlugs?: string[],
	/** "Print some pieces…": only these pieces of the single part in `partSlugs`. */
	comps?: number[]
) =>
	call<{ manual?: boolean; printer?: { id: string; name: string } }>(
		'POST',
		`/api/printers/${encodeURIComponent(printerId)}/expect`,
		{ buildId, plateNumber, partSlugs, comps }
	);

// ---- kit status (any signed-in user)

export const getKitStatus = (templateId: string) =>
	call<{ status: import('#lib/domain/kit-import.ts').KitStatusDto; canImport: boolean }>(
		'GET',
		`${tpl(templateId)}/kit-status`
	);

// ---- setup wizard

/** Remember the setup step (1 to 5) a build is on; null = setup finished. */
export const setSetupStep = (buildId: string, step: number | null) =>
	call('PATCH', `${b(buildId)}/setup`, { step });

/** Step 1: `own: true` points the build at a workspace-owned copy of its kit (for your own files). */
export const chooseTemplate = (buildId: string, own: boolean) =>
	call<{ templateId: string }>('POST', `${b(buildId)}/template`, { own });

/** Studio draft → tracked build. The draft keeps its design, variants, printer, plates and files. */
export const promoteDraft = (buildId: string) => call('POST', `${b(buildId)}/promote`);

/** A Studio draft in a workspace (no tracking); returns its id. */
export const createDraft = (organizationId: string, templateId: string, name: string) =>
	call<{ id: string }>('POST', '/api/builds', { organizationId, templateId, name, kind: 'draft' });

export interface FoundAccount {
	id: string;
	name: string;
	email: string;
	isAdmin: boolean;
	canGrant: boolean;
}

/** Site admins only: accounts matching `q` (name or email), for the hand-over picker. */
export const searchAccounts = async (q: string) =>
	(await call<{ users?: FoundAccount[] }>('GET', `/api/account/users?q=${encodeURIComponent(q)}`))
		.users ?? [];
