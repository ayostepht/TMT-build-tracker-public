import type { ThreeMfPlate, ThreeMfSummary } from '#lib/domain/threemf.ts';
import { prepareThreeMfBody } from '../threemf-slim.ts';
import { b, call } from './core.ts';
import { sendRaw } from './upload.ts';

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
