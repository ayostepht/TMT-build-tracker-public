import { isObj, type Obj } from '#lib/domain/guards.ts';
/**
 * Plate layouts and slicer uploads for a build (Milestone 5).
 *
 * - `setPlateLayout`: replace the build's plates with a built-in layout.
 * - `createUpload` / `applyUpload` / `discardUpload`: parse a sliced or unsliced
 *   3MF, let the user map its objects to parts, and replace the plates.
 *
 * A sliced file can be used two ways (`mode` in the apply body): `plates` (default) makes the file's plates
 * the build's plates exactly as sliced, `template` keeps the build's own plates and only learns per-part
 * print time and grams from the file (the build's "print template", see `part-profiles.ts`). `plates`
 * learns the per-part data too, so a later recolor can re-arrange with it.
 *
 * Replacing plates detaches print logs from the old plates. Logs attached to a
 * plate (`plateNumber`) would point at plates that no longer exist, so the caller
 * must pass `convertRuns: true` (else 409): each such log becomes part logs, one
 * per part the old plate covered, with grams and hours split between them, and
 * part statuses are left exactly as they are.
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { runTargets } from '#lib/domain/actions.ts';
import {
	matchPlates,
	objectKey,
	suggestVariants,
	MATCH_THRESHOLD,
	type MatchPart,
	type ObjectMatch
} from '#lib/domain/plates-match.ts';
import { planPlateParts, twinGroups } from '#lib/domain/twins.ts';
import { customMapProblems } from '#lib/domain/custom-map.ts';
import {
	checkUploadPieces,
	filePlatePieces,
	keepPlatePieces,
	matchedPlates,
	matchesOwnPlate,
	matchFilePlates
} from '#lib/domain/upload-pieces.ts';
import {
	currentPieceAssignment,
	prunePartPieces,
	type PiecesProposal
} from '#lib/domain/plate-pieces.ts';
import { cleanText } from '#lib/domain/file-text.ts';
import { toStoredSummary, type StoredSummary, type ThreeMfSummary } from '#lib/domain/threemf.ts';
import type { BuildView } from '#lib/domain/types.ts';
import { isCustomPlate, isCustomSource, MAX_RUNS } from '#lib/domain/custom.ts';
import { deltaE } from '#lib/domain/color.ts';
import { inactiveSlugs, resolveChoices, validateChoices } from '#lib/domain/variants.ts';
import type { ArrangedPlate, ArrangementInfo, ArrangeWarning } from '#lib/domain/arrange.ts';
import type { PrintFootprint } from '#lib/domain/print-footprint.ts';
import type { Silhouette } from '#lib/domain/silhouette.ts';
import { ApiError, buildAccess } from '../access';
import { diskHasRoom, uploadsDir } from '../config';
import { assertRunTotal, assertUploadRoom, parsedUploadBytes } from '../quota';
import { advisoryLock, first, one, type Db, type DbOrTx } from '../db';
import {
	buildCustomPieces,
	buildPlates,
	builds,
	buildUploads,
	printerJobs,
	printers,
	printRuns,
	templatePlateLayouts
} from '../db/schema';
import { BuildStartedError } from './started-guard';
import { livePrintingSlugs, mutateBuild } from './actions';
import {
	ARRANGED_LAYOUT,
	ARRANGED_SOURCE,
	hasPlateRuns,
	layoutHintFor,
	loadFootprints,
	PLANNER_VERSION,
	planArrangement,
	type Plan,
	planForBuild,
	signature,
	carryManuals,
	manualTimes,
	type PlateManuals,
	writePlan
} from './arrange-plan';
import { type FigureInput, ownPrinterName, writePrinterFigures } from './plan-figures';
import { gramsSourceOf, loadBuildViewPinned } from './view';
import {
	clearKitThumbs,
	customThumbRel,
	CUSTOM_SLUG,
	detachCustomPlates,
	removeCustomThumb,
	takeCustomPlates,
	type CustomPlateRow
} from './custom-plates';
import { clearProfiles, learnFromSummary, storeProfiles } from './part-profiles';
import { ensureSilhouettes } from '../print-geometry/store';

const bad = (m: string): never => {
	throw new ApiError(400, m);
};

export const UPLOAD_KIND = '3mf';

// ---- paths

export const uploadDir = (uploadId: string) => join(uploadsDir(), '3mf', uploadId);
export const uploadThumbPath = (uploadId: string, n: number) =>
	join(uploadDir(uploadId), `plate_${n}.png`);
export const buildThumbRel = (buildId: string, n: number) => `plates/${buildId}/${n}.png`;
export const buildThumbAbs = (buildId: string, n: number) =>
	join(uploadsDir(), buildThumbRel(buildId, n));

/** Kit plate thumbnails only: a custom piece's plates (and their thumbnails) survive a plate replacement. */
const clearBuildThumbs = clearKitThumbs;

// ---- layouts

export interface LayoutInfo {
	key: string;
	name: string;
	printerNote: string;
	isDefault: boolean;
	plateCount: number;
}

export async function listLayouts(db: DbOrTx, templateId: string): Promise<LayoutInfo[]> {
	return (
		await db
			.select()
			.from(templatePlateLayouts)
			.where(eq(templatePlateLayouts.templateId, templateId))
			.orderBy(asc(templatePlateLayouts.sort))
	).map((l) => ({
		key: l.key,
		name: l.name,
		printerNote: l.printerNote,
		isDefault: l.isDefault,
		plateCount: l.plates.length
	}));
}

/** Layouts of the build's template plus the build's current choice (null = template default). */
export async function buildLayouts(db: DbOrTx, buildId: string, userId: string) {
	if (!(await buildAccess(db, buildId, userId))) throw new ApiError(404, 'Not found');
	const b = await first(db.select().from(builds).where(eq(builds.id, buildId)));
	if (!b) throw new ApiError(404, 'Not found');
	const layouts = await listLayouts(db, b.templateId);
	return {
		layouts,
		current: b.plateLayout ?? layouts.find((l) => l.isDefault)?.key ?? null
	};
}

/**
 * Turn print logs attached to plates into part logs. Returns how many logs were
 * converted. Statuses are not touched: part state stays as it is.
 */
async function convertPlateRuns(tx: DbOrTx, buildId: string, view: BuildView): Promise<number> {
	const attached = view.runs.filter((r) => r.plateNumber != null);
	// one run per active part for each attached run: refuse before touching anything when over the cap
	const created = attached.reduce((n, r) => n + runTargets(view, r).length, 0);
	assertRunTotal(view.runs.length - attached.length + created);
	for (const r of attached) {
		const targets = runTargets(view, r);
		if (!targets.length) {
			// log of a plate whose parts are all inactive: nothing to keep it on
			await tx.delete(printRuns).where(eq(printRuns.id, r.id));
			continue;
		}
		const share = (v: number | null) =>
			v == null ? null : Math.round((v / targets.length) * 100) / 100;
		const estShare = r.estSeconds == null ? null : Math.round(r.estSeconds / targets.length);
		// A piece run has exactly one target (its part) and keeps its pieces.
		const comps = targets.length === 1 && r.comps?.length ? r.comps : null;
		// The first target reuses the original row (same id, creation time and every other column), so
		// a printer job's `run_id` and the run's activity rows still point at it. Only the plate link
		// goes. Further targets (a whole-plate or subset log) get their own rows with the same
		// creation time, date, result, printer, user and note, and a share of grams, hours and planned time.
		await tx
			.update(printRuns)
			.set({
				plateNumber: null,
				partSlug: targets[0],
				partSlugs: null,
				comps,
				grams: share(r.grams),
				hours: share(r.hours),
				estSeconds: estShare
			})
			.where(eq(printRuns.id, r.id));
		for (const slug of targets.slice(1))
			await tx.insert(printRuns).values({
				buildId,
				plateNumber: null,
				partSlug: slug,
				partSlugs: null,
				date: r.date,
				result: r.result,
				grams: share(r.grams),
				hours: share(r.hours),
				estSeconds: estShare,
				printer: r.printer,
				userId: r.userId,
				note: r.note,
				createdAt: r.createdAt == null ? undefined : new Date(r.createdAt)
			});
	}
	return attached.length;
}

function requireConversion(view: BuildView, convertRuns: boolean) {
	const n = view.runs.filter((r) => r.plateNumber != null).length;
	if (n > 0 && !convertRuns)
		throw new ApiError(
			409,
			`${n} print log${n === 1 ? ' is' : 's are'} attached to the current plates. Changing the plates converts them to part logs; confirm to continue.`
		);
}

/**
 * Guard for every path that deletes or renumbers `build_plates` under a build that may have started.
 *
 * - A live printer job (printing / paused) on the build: refused outright, no override; the job points
 *   at a plate number that would change.
 * - Started with nothing live (runs logged, parts printed or set to Printing by hand): needs
 *   `confirm: true` or the older `convertRuns: true` (409 `build-started` otherwise). The retry also converts plate logs, so the one
 *   prompt covers both.
 * - Not started: nothing to confirm; the old plate-log check (`requireConversion`) still applies.
 *
 * Returns the effective `convertRuns`.
 */
async function guardPlateReplace(
	tx: DbOrTx,
	buildId: string,
	view: BuildView,
	body: { convertRuns: boolean; confirm: boolean }
): Promise<boolean> {
	const st = view.started;
	if (st.liveJobs > 0) {
		const jobs = await tx
			.select({
				plate: printerJobs.plateNumber,
				printer: printers.name
			})
			.from(printerJobs)
			.leftJoin(printers, eq(printers.id, printerJobs.printerId))
			.where(
				and(eq(printerJobs.buildId, buildId), inArray(printerJobs.status, ['printing', 'paused']))
			);
		const liveJob = jobs[0];
		const what =
			liveJob?.plate != null
				? `Plate ${liveJob.plate} is printing${liveJob.printer ? ` on ${liveJob.printer}` : ''}`
				: liveJob?.printer
					? `A print is running on ${liveJob.printer}`
					: 'A print is running';
		throw new BuildStartedError(
			st,
			`${what}. Re-arranging would renumber the plates; wait until the print finishes.`
		);
	}
	if (st.started && !(body.confirm || body.convertRuns)) {
		const bits: string[] = [];
		if (st.runs > 0)
			bits.push(`${st.runs} print log${st.runs === 1 ? '' : 's'} will become part logs`);
		if (st.printingParts > 0) {
			const names = Object.values(view.state)
				.filter((s) => s.status === 'Printing')
				.map((s) => view.parts.find((p) => p.slug === s.slug)?.name ?? s.slug);
			bits.push(
				`${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} ${names.length === 1 ? 'is' : 'are'} marked Printing by hand`
			);
		}
		throw new BuildStartedError(
			st,
			`This build has started printing. Changing the plates renumbers them${bits.length ? `; ${bits.join('; ')}` : ''}. Part statuses stay as they are.`
		);
	}
	return body.convertRuns || body.confirm;
}

export async function setPlateLayout(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<{ plates: number; convertedRuns: number }> {
	if (!isObj(body) || typeof body.key !== 'string') bad('key is required');
	const key = (body as Obj).key as string;
	const flags = {
		convertRuns: (body as Obj).convertRuns === true,
		confirm: (body as Obj).confirm === true
	};
	let result = { plates: 0, convertedRuns: 0 };
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const b = await one(tx.select().from(builds).where(eq(builds.id, buildId)));
		const layout = await first(
			tx
				.select()
				.from(templatePlateLayouts)
				.where(
					and(eq(templatePlateLayouts.templateId, b.templateId), eq(templatePlateLayouts.key, key))
				)
		);
		if (!layout) bad('Unknown plate layout');
		const convertRuns = await guardPlateReplace(tx, buildId, view, flags);
		requireConversion(view, convertRuns);
		const convertedRuns = await convertPlateRuns(tx, buildId, view);
		const reattachCustom = await detachCustomPlates(tx, buildId);
		await tx.delete(buildPlates).where(eq(buildPlates.buildId, buildId));
		for (const p of layout!.plates)
			await tx.insert(buildPlates).values({
				buildId,
				number: p.number,
				name: p.name,
				estSeconds: p.estSeconds,
				runs: p.runs,
				perPartRuns: p.perPartRuns ?? false,
				parts: p.parts,
				partPieces: {},
				source: `layout:${key}`
			});
		await reattachCustom();
		await tx.update(builds).set({ plateLayout: key }).where(eq(builds.id, buildId));
		clearBuildThumbs(buildId);
		result = { plates: layout!.plates.length, convertedRuns };
		return {
			kind: 'plates.layout',
			payload: { key, name: layout!.name, plates: layout!.plates.length, convertedRuns }
		};
	});
	return result;
}

// ---- uploads

/** Matching input for the build's template: every part, inactive variants included. */
function matchParts(view: BuildView): MatchPart[] {
	return view.allParts.map((p) => ({
		slug: p.slug,
		name: p.name,
		sourceFile: p.sourceFile,
		notes: p.notes,
		allowedMaterials: p.allowedMaterials,
		components: p.components,
		variantGroup: p.variantGroup,
		variantOption: p.variantOption
	}));
}

const family = (m: string) => (/^[A-Za-z]+/.exec(m.trim())?.[0] ?? '').toUpperCase();

export interface UploadSuggestions {
	/** Per object key (`plate:objectId`): the matcher's verdict. */
	matches: Record<string, ObjectMatch>;
	/** Per object key: suggested part slug, or null when nothing matched well enough. */
	mapping: Record<string, string | null>;
	/** 3MF filament index (as a string) → build filament role key. */
	filamentMap: Record<string, string | null>;
	/** group key → option key, only for groups the file speaks about. */
	variantChoices: Record<string, string>;
	/** Groups of parts cut from the same source object (every template part, inactive variants included). */
	twinGroups: string[][];
}

export function suggestUpload(view: BuildView, summary: StoredSummary): UploadSuggestions {
	const parts = matchParts(view);
	const customParts = view.parts.filter((p) => p.custom);
	const matches = matchPlates(
		summary.plates,
		parts,
		summary.filaments,
		customParts.map((p) => ({ slug: p.slug, name: p.name }))
	);
	const mapping: Record<string, string | null> = {};
	for (const [k, m] of Object.entries(matches))
		mapping[k] = m.slug && m.confidence >= MATCH_THRESHOLD ? m.slug : null;
	const roleOf = new Map([...view.allParts, ...customParts].map((p) => [p.slug, p.role]));
	const filamentMap: Record<string, string | null> = {};
	for (const f of summary.filaments) {
		const tally = new Map<string, number>();
		for (const pl of summary.plates)
			for (const o of pl.objects) {
				const slug = mapping[objectKey(pl.index, o.id)];
				if (slug && o.filamentIndex === f.index) {
					const role = roleOf.get(slug);
					if (role) tally.set(role, (tally.get(role) ?? 0) + o.count);
				}
			}
		const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
		// No object-to-filament link (Elegoo sliced exports): same material, nearest color of the build's roles.
		const sameMaterial = view.filaments.filter((r) => family(r.material) === family(f.type));
		const byMaterial = (
			f.color && sameMaterial.length > 1
				? [...sameMaterial].sort((a, b) => deltaE(a.hex, f.color!) - deltaE(b.hex, f.color!))[0]
				: sameMaterial[0]
		)?.key;
		filamentMap[String(f.index)] = best ?? byMaterial ?? null;
	}
	const matched = Object.values(mapping).filter((s): s is string => !!s);
	return {
		matches,
		mapping,
		filamentMap,
		variantChoices: suggestVariants(view.variantGroups, matched),
		twinGroups: twinGroups(parts)
	};
}

/**
 * Store a freshly parsed 3MF for review. Thumbnails go to disk next to the upload so the
 * review screen can show them; the original file is not kept. Older unapplied uploads of
 * the build are discarded.
 */
export async function createUpload(
	db: Db,
	buildId: string,
	userId: string,
	file: { name: string; size: number },
	parsed: ThreeMfSummary,
	view: BuildView
): Promise<{ uploadId: string; summary: StoredSummary; suggestions: UploadSuggestions }> {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	if (!access.canEdit) throw new ApiError(403, 'Your role cannot edit');
	const summary = toStoredSummary(parsed);
	// The quota check and the insert run under one lock so two uploads at once cannot both pass it.
	const { row, stale } = await db.transaction(async (tx) => {
		await advisoryLock(tx, `quota:upload:${access.organizationId}`);
		const stale = await tx
			.select({ id: buildUploads.id })
			.from(buildUploads)
			.where(and(eq(buildUploads.buildId, buildId), eq(buildUploads.status, 'parsed')));
		// Kept on disk: the plate thumbnails (the 3MF itself is deleted after parsing). Replacing the
		// build's pending uploads counts only the difference; refused before anything is written.
		const newBytes = parsed.plates.reduce((n, p) => n + (p.thumbnail?.length ?? 0), 0);
		const freed = stale.reduce((n, s) => n + parsedUploadBytes(s.id), 0);
		// The route checked the disk floor before the body arrived; thumbnails are written now, so check again.
		if (newBytes > 0 && !diskHasRoom(uploadsDir()))
			throw new ApiError(507, 'The server is almost out of disk space');
		if (newBytes > freed)
			await assertUploadRoom(tx, access.organizationId, newBytes - freed, { userId });
		if (stale.length)
			await tx
				.update(buildUploads)
				.set({ status: 'discarded' })
				.where(
					inArray(
						buildUploads.id,
						stale.map((s) => s.id)
					)
				);
		const [row] = await tx
			.insert(buildUploads)
			.values({
				buildId,
				kind: UPLOAD_KIND,
				// the name comes from the query string: Postgres text rejects a NUL, so it is cleaned like file text
				fileName: cleanText(file.name, 255),
				size: file.size,
				summary: summary as unknown as Obj,
				status: 'parsed',
				createdBy: userId
			})
			.returning({ id: buildUploads.id });
		return { row, stale };
	});
	for (const s of stale) rmSync(uploadDir(s.id), { recursive: true, force: true });
	mkdirSync(uploadDir(row.id), { recursive: true });
	for (const p of parsed.plates)
		if (p.thumbnail) writeFileSync(uploadThumbPath(row.id, p.index), p.thumbnail);
	return { uploadId: row.id, summary, suggestions: suggestUpload(view, summary) };
}

export async function getUpload(db: DbOrTx, buildId: string, uploadId: string) {
	const u = await first(
		db
			.select()
			.from(buildUploads)
			.where(and(eq(buildUploads.id, uploadId), eq(buildUploads.buildId, buildId)))
	);
	if (!u) throw new ApiError(404, 'Upload not found');
	return u;
}

/** For the review screen's thumbnails. */
export async function uploadThumbnailFile(
	db: DbOrTx,
	buildId: string,
	userId: string,
	uploadId: string,
	n: number
) {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	const u = await getUpload(db, buildId, uploadId);
	if (u.status !== 'parsed') throw new ApiError(404, 'Not found');
	const path = uploadThumbPath(uploadId, n);
	if (!existsSync(path)) throw new ApiError(404, 'No thumbnail');
	return path;
}

export async function discardUpload(
	db: DbOrTx,
	buildId: string,
	userId: string,
	uploadId: string
): Promise<void> {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	if (!access.canEdit) throw new ApiError(403, 'Your role cannot edit');
	await getUpload(db, buildId, uploadId);
	// The change is conditional on the upload still being `parsed`, and the folder goes only when this call
	// made it: a late discard (a second tab, a retry) cannot overwrite an `applied` upload or delete the
	// folder an apply is copying thumbnails from.
	const done = await db
		.update(buildUploads)
		.set({ status: 'discarded' })
		.where(
			and(
				eq(buildUploads.id, uploadId),
				eq(buildUploads.buildId, buildId),
				eq(buildUploads.status, 'parsed')
			)
		)
		.returning({ id: buildUploads.id });
	if (done.length > 0) rmSync(uploadDir(uploadId), { recursive: true, force: true });
}

/**
 * The mapping from the body: object key → slug of one of the build's kit parts (any option, as listed in
 * `view.allParts`) or of one of this build's custom parts (active ones, `view.parts` with `custom`). Anything
 * else, a custom part of another build included, is a 400: the client's word is never trusted for a slug.
 */
function parseMapping(v: unknown, view: BuildView): Record<string, string | null> {
	if (!isObj(v)) return bad('mapping must be an object');
	const known = new Set([
		...view.allParts.map((p) => p.slug),
		...view.parts.filter((p) => p.custom).map((p) => p.slug)
	]);
	const out: Record<string, string | null> = {};
	for (const [k, s] of Object.entries(v)) {
		if (s === null || s === '') {
			out[k] = null;
			continue;
		}
		if (typeof s !== 'string' || !known.has(s)) bad('Unknown part in mapping');
		out[k] = s as string;
	}
	return out;
}

/**
 * `partPieces` from the body: plate number -> part slug -> piece indexes (whole numbers). Anything of another
 * shape is a 400. Whether the lists are right is `checkUploadPieces`'s verdict.
 */
function parsePartPiecesBody(v: unknown): PiecesProposal {
	if (!isObj(v)) return bad('partPieces must be an object');
	const out: PiecesProposal = {};
	for (const [plate, per] of Object.entries(v)) {
		if (!/^\d{1,5}$/.test(plate) || !isObj(per)) bad('partPieces must map plate numbers to parts');
		const entry: Record<string, number[]> = Object.create(null);
		for (const [slug, list] of Object.entries(per as Obj)) {
			if (!Array.isArray(list) || list.length > 200 || !list.every((i) => Number.isInteger(i)))
				bad('partPieces lists whole piece numbers');
			entry[slug] = list as number[];
		}
		out[+plate] = entry;
	}
	return out;
}

/** The typed time and typed grams of a stored plate (what survives a plate being written again). */
function manualsOf(o: CustomPlateRow): PlateManuals {
	const typed = gramsSourceOf(o, undefined, false) === 'user' && (o.slicerGrams ?? 0) > 0;
	return {
		manualEstSeconds: o.manualEstSeconds ?? null,
		manualEstSource: o.manualEstSeconds ? (o.manualEstSource ?? 'user') : null,
		typedGrams: typed
			? { slicerGrams: o.slicerGrams, slicerByPart: o.slicerByPart, slicerGramsSource: 'user' }
			: undefined
	};
}

/**
 * "Keep my plates": record the pieces per plate the maker confirmed, for the named parts only. The server
 * decides what may be recorded (`keepPlatePieces`: every holding plate matched by a file plate, none that
 * prints more than once, the part untouched: not printing, no tick, no log), never the client. Anything else
 * is a 400 and the whole apply rolls back. Lists are checked as "Use these plates" checks them
 * (`checkUploadPieces`: every piece on exactly one plate) and stored in the same shape (`prunePartPieces`);
 * other parts' entries on those plates stay. A part whose recorded pieces are already these is not written.
 * Returns how many parts were changed.
 */
async function recordKeptPieces(
	tx: DbOrTx,
	buildId: string,
	view: BuildView,
	matched: ReadonlySet<number>,
	stored: readonly {
		number: number;
		parts: string[];
		partPieces: Record<string, number[]> | null;
	}[],
	proposal: PiecesProposal
): Promise<number> {
	const named = new Set(Object.values(proposal).flatMap((per) => Object.keys(per)));
	if (!named.size) return 0;
	const keep = keepPlatePieces(view, matched, await livePrintingSlugs(tx, buildId));
	for (const slug of named) {
		const part = view.parts.find((p) => p.slug === slug);
		if (!part) return bad('Unknown part');
		const offer = keep.offered.find((o) => o.slug === slug);
		if (!offer)
			return bad(
				keep.notes.find((n) => n.slug === slug)?.message ??
					`${part.name} is not on two or more plates this file matches, so its pieces are not changed here.`
			);
		for (const [plate, per] of Object.entries(proposal))
			if (per[slug] && !offer.plates.includes(+plate)) bad(`${part.name} is not on plate ${plate}`);
	}
	const check = checkUploadPieces(
		view.parts.filter((p) => named.has(p.slug)),
		view.plates,
		proposal
	);
	if (!check.ok) bad(check.messages.join('. '));
	const next = new Map(stored.map((r) => [r.number, { ...(r.partPieces ?? {}) }]));
	let changed = 0;
	for (const slug of named) {
		const now = currentPieceAssignment(view, slug);
		const want = Object.fromEntries(
			Object.entries(check.assignment).map(([n, per]) => [n, per[slug]])
		);
		if (now && sameLists(now, want)) continue;
		for (const [n, list] of Object.entries(want)) next.get(+n)![slug] = list;
		changed++;
	}
	if (!changed) return 0;
	for (const r of stored) {
		const pieces = prunePartPieces(r.parts, next.get(r.number));
		if (sameLists(pieces, r.partPieces ?? {})) continue;
		await tx
			.update(buildPlates)
			.set({ partPieces: pieces })
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, r.number)));
	}
	return changed;
}
/** Two maps of lists hold the same keys and lists (jsonb returns keys in its own order). */
const sameLists = (a: Record<string, number[]>, b: Record<string, number[]>) => {
	const ka = Object.keys(a);
	return (
		ka.length === Object.keys(b).length &&
		ka.every(
			(k) =>
				Object.hasOwn(b, k) && a[k].length === b[k].length && a[k].every((v, i) => v === b[k][i])
		)
	);
};

export interface ApplyResult {
	plates: number;
	skipped: number;
	convertedRuns: number;
	mode: 'plates' | 'template' | 'printer';
	/** Parts the file taught the build about (print template). */
	learned: number;
	/** Plates were re-arranged right away (template mode with `arrange: true`). */
	arranged: boolean;
	/** Plates whose object stands for several parts that share a source object (plate number → parts and runs each). */
	twinPlates: { plate: number; parts: string[]; runsPerPart: number; totalRuns: number }[];
	/** Things to look at after applying (runs that do not divide between twins, mixed plates). */
	warnings: string[];
	/** Plates of custom parts: written at their file number ("plates") or updated in place ("template"). */
	customPlates: number;
	/** "template" mode: uploaded plates that took their own file plate's time and grams (same number, parts, runs). */
	ownFigurePlates?: number;
	/** "template" mode: parts whose pieces per plate the maker confirmed and this apply recorded (changed ones only). */
	pieceParts?: number;
	/** "printer" mode: which file plates became figures of which of the build's plates, and what was left out. */
	printerFigures?: {
		printer: string;
		printerId: string;
		/** Other printers of the same model that got the same figures. */
		also: string[];
		matched: { file: number; plate: number; estSeconds: number | null; grams: number | null }[];
		/** File plate numbers that are none of the build's plates (or carry no time or grams): ignored. */
		unmatched: number[];
	};
}

export async function applyUpload(
	db: Db,
	buildId: string,
	userId: string,
	uploadId: string,
	body: unknown
): Promise<ApplyResult> {
	if (!isObj(body)) bad('Invalid body');
	const b = body as Obj;
	const flags = { convertRuns: b.convertRuns === true, confirm: b.confirm === true };
	const mode = b.mode === 'template' ? 'template' : b.mode === 'printer' ? 'printer' : 'plates';
	let result: ApplyResult = {
		plates: 0,
		skipped: 0,
		convertedRuns: 0,
		mode,
		learned: 0,
		arranged: false,
		twinPlates: [],
		warnings: [],
		customPlates: 0
	};
	// File work for custom plates (thumbnail copies and deletions) and the removal of the upload's folder
	// (where those thumbnails are copied from) runs once the transaction has committed, never inside it:
	// a rollback then leaves the files and the upload exactly as they were.
	const customFiles: (() => void)[] = [];
	let removeUploadDir = false;
	// set as the callback's last statement: the transaction's own work is done (it may still fail to commit)
	let callbackDone = false;
	try {
		await mutateBuild(db, buildId, userId, async (tx, view, now) => {
			const up = await getUpload(tx, buildId, uploadId);
			if (up.status !== 'parsed')
				throw new ApiError(409, 'This upload was already applied or discarded');
			const summary = up.summary as unknown as StoredSummary;
			const mapping = parseMapping(b.mapping, view);

			// own keys only: slot ids come from the file and may be `constructor` or `__proto__`
			const filamentMap: Record<string, string> = Object.create(null);
			if (b.filamentMap !== undefined) {
				if (!isObj(b.filamentMap)) bad('filamentMap must be an object');
				for (const [idx, role] of Object.entries(b.filamentMap as Obj)) {
					if (role === null || role === '') continue;
					if (typeof role !== 'string' || !view.filaments.some((f) => f.key === role))
						bad('Unknown filament in filamentMap');
					filamentMap[idx] = role as string;
				}
			}
			let choices = view.variantChoices;
			if (mode === 'plates' && b.variantChoices !== undefined) {
				if (!isObj(b.variantChoices)) bad('variantChoices must be an object');
				const err = validateChoices(view.variantGroups, b.variantChoices as Obj);
				if (err) bad(err);
				choices = resolveChoices(view.variantGroups, {
					...view.variantChoices,
					...(b.variantChoices as Record<string, string>)
				});
			}

			// Objects whose twins the user chose not to add (`single`: object keys).
			const single: Record<string, boolean> = {};
			if (b.single !== undefined) {
				if (!isObj(b.single)) bad('single must be an object');
				for (const [k, v] of Object.entries(b.single as Obj)) if (v === true) single[k] = true;
			}
			const groups = twinGroups(matchParts(view));
			const inactive = inactiveSlugs(view.variantGroups, choices);
			const rows = summary.plates
				.map((pl) => {
					const plan = planPlateParts({
						plateIndex: pl.index,
						objects: pl.objects,
						mapping,
						single,
						groups,
						isActive: (s) => !inactive.has(s),
						runsHint: pl.runsHint
					});
					const fg: Record<string, number> = {};
					// grams of filaments left on "Not tracked" (a support filament, say): not in this build
					let untracked = 0;
					for (const [idx, g] of Object.entries(pl.filamentGrams)) {
						const role = filamentMap[idx];
						if (role && g > 0)
							fg[role] = Math.round(((Object.hasOwn(fg, role) ? fg[role] : 0) + g) * 100) / 100;
						else if (g > 0) untracked += g;
					}
					// the plate's weight without them; with every filament untracked the file's total stands
					const total =
						pl.grams && untracked > 0 && Object.keys(fg).length
							? Math.max(Math.round((pl.grams - untracked) * 100) / 100, 0) ||
								Math.round(Object.values(fg).reduce((a, c) => a + c, 0) * 100) / 100
							: pl.grams;
					return { pl, plan, slugs: plan.parts, fg, total };
				})
				.filter((r) => r.slugs.length > 0);
			if (!rows.length) bad('Map at least one object to a part first');

			const finishUpload = async () => {
				// conditional on the upload still being `parsed`: a discard that landed after this transaction
				// read the row must not be overwritten (the transaction rolls back with the 409)
				const done = await tx
					.update(buildUploads)
					.set({
						status: 'applied',
						summary: { ...(up.summary as Obj), mapping, filamentMap, variantChoices: choices }
					})
					.where(and(eq(buildUploads.id, uploadId), eq(buildUploads.status, 'parsed')))
					.returning({ id: buildUploads.id });
				if (done.length === 0)
					throw new ApiError(409, 'This upload was already applied or discarded');
				removeUploadDir = true;
			};

			// "Times for another printer": figures for one printer (and same-model printers); plates, part profiles and
			// the arrangement are never touched, so no plate-replace guard applies (docs/dev/plans/print-planner.md 3).
			if (mode === 'printer') {
				await ownPrinterName(tx, view, b.printerId); // 400 without one, 404 for a printer of another workspace
				if (!summary.sliced)
					bad('This file has no print times or grams. Slice it for that printer first.');
				const source = `upload:${uploadId}`;
				const targets = [b.printerId as string];
				const me = view.planPrinters?.find((p) => p.id === b.printerId);
				if (b.alsoSameModel === true && me?.catalogId)
					for (const p of view.planPrinters ?? [])
						if (p.id !== me.id && p.catalogId === me.catalogId) targets.push(p.id);
				const fileRows = rows.map((r) => ({
					r,
					number: r.pl.index,
					parts: r.slugs,
					runs: r.plan.runs,
					perPartRuns: r.plan.perPartRuns,
					partPieces: filePlatePieces(
						view.parts,
						r.pl.objects.flatMap((o) => {
							const slug = mapping[objectKey(r.pl.index, o.id)];
							return slug ? [{ slug, name: o.name }] : [];
						})
					)
				}));
				const pairs = matchFilePlates(fileRows, view.plates);
				const figures: FigureInput[] = [];
				const matched: NonNullable<ApplyResult['printerFigures']>['matched'] = [];
				for (const f of fileRows) {
					const plate = pairs.get(f.number);
					if (plate === undefined) continue;
					const { pl, plan, fg, total } = f.r;
					if (!pl.estSeconds && !total) continue;
					figures.push({
						plate,
						estSeconds: pl.estSeconds,
						grams: total,
						filamentGrams: plan.perPartRuns ? {} : fg
					});
					matched.push({ file: pl.index, plate, estSeconds: pl.estSeconds, grams: total });
				}
				if (!figures.length)
					bad('None of the file’s plates is one of your plates (or they carry no time or grams)');
				const done = [];
				for (const id of targets)
					done.push(
						await writePrinterFigures(tx, view, id, figures, source, now, {
							fileName: up.fileName
						})
					);
				const head = done[0];
				const unmatched = summary.plates
					.map((p) => p.index)
					.filter((n) => !matched.some((m) => m.file === n));
				const also = done.slice(1).map((d) => d.printer);
				await finishUpload();
				result = {
					plates: matched.length,
					skipped: unmatched.length,
					convertedRuns: 0,
					mode,
					learned: 0,
					arranged: false,
					twinPlates: [],
					warnings: [],
					customPlates: 0,
					printerFigures: {
						printer: head.printer,
						printerId: head.printerId,
						also,
						matched,
						unmatched
					}
				};
				callbackDone = true;
				return {
					kind: 'plan.figures',
					payload: {
						fileName: up.fileName,
						printer: head.printer,
						printerId: head.printerId,
						plates: head.plates,
						unmatched: unmatched.length,
						...(also.length ? { also } : {})
					}
				};
			}

			// Plates of custom parts: one plate per custom part, never mixed with kit parts (see `custom-map.ts`).
			const customParts = new Map(view.parts.filter((p) => p.custom).map((p) => [p.slug, p]));
			const isCustomRow = (r: (typeof rows)[number]) =>
				r.slugs.length === 1 && customParts.has(r.slugs[0]);
			const problems = customMapProblems(
				rows.map((r) => ({ index: r.pl.index, parts: r.slugs })),
				new Map([...customParts].map(([slug, p]) => [slug, p.name]))
			);
			for (const [plate, why] of problems) bad(`Plate ${plate}: ${why}`);
			const customRows = rows.filter(isCustomRow);
			// Pieces per plate ("Use these plates" only). A client that sends `partPieces` (the upload review always
			// does) must list every piece of a part that sits on two or more plates exactly once; one that sends
			// nothing keeps the whole-part behaviour. Custom plates and multi-run plates never take a list.
			let piecesByPlate: PiecesProposal = {};
			if (mode === 'plates' && b.partPieces !== undefined) {
				const check = checkUploadPieces(
					view.allParts,
					rows
						.filter((r) => !isCustomRow(r))
						.map((r) => ({
							number: r.pl.index,
							parts: r.slugs,
							runs: r.plan.runs,
							perPartRuns: r.plan.perPartRuns
						})),
					parsePartPiecesBody(b.partPieces)
				);
				if (!check.ok) bad(check.messages.join('. '));
				piecesByPlate = check.assignment;
			}
			const kitMapping = Object.fromEntries(
				Object.entries(mapping).map(([k, v]) => [k, v && customParts.has(v) ? null : v])
			);

			// What the file teaches about each part (both modes).
			const learnedProfiles = await learnFromSummary(tx, {
				templateId: view.build.templateId,
				summary,
				mapping: kitMapping,
				filamentMap,
				allParts: view.allParts,
				fileName: up.fileName,
				uploadId
			});
			const storeLearned = async () =>
				learnedProfiles.length
					? await storeProfiles(tx, buildId, learnedProfiles, {
							source: `upload:${uploadId}`,
							fileName: up.fileName,
							plates: summary.plates.length,
							printer: summary.printer
						})
					: 0;

			if (mode === 'template') {
				// "Arrange now" replaces the plates, so there is nothing to record pieces on.
				if (b.arrange === true && b.partPieces !== undefined)
					bad('Pieces of a part cannot be recorded while the plates are re-arranged');
				if (!summary.sliced || (!learnedProfiles.length && !customRows.length))
					bad(
						'This file has no print times or grams for the mapped parts, so there is nothing to learn. Slice it first, or use its plates.'
					);
				let arranged = false;
				let convertedRuns = 0;
				if (b.arrange === true) {
					if (!view.printer) bad('Choose a printer first to arrange plates');
					requireConversion(view, await guardPlateReplace(tx, buildId, view, flags));
				}
				const learned = await storeLearned();
				// A file plate mapped to a custom part updates that part's plate in place (before any re-arrange
				// picks the custom plates up again): time, grams and picture, not its number, name or runs.
				let customUpdated = 0;
				for (const r of customRows) {
					const slug = r.slugs[0];
					const pieceId = customParts.get(slug)!.custom!.pieceId;
					const old = (
						await tx
							.select()
							.from(buildPlates)
							.where(
								and(eq(buildPlates.buildId, buildId), eq(buildPlates.source, `custom:${pieceId}`))
							)
					).find((x) => x.parts[0] === slug);
					if (!old) continue;
					const typed = manualsOf(old).typedGrams;
					const rel = customThumbRel(buildId, slug);
					const src = uploadThumbPath(uploadId, r.pl.index);
					const hasThumb = r.pl.hasThumbnail && existsSync(src);
					await tx
						.update(buildPlates)
						.set({
							...(r.pl.estSeconds ? { estSeconds: r.pl.estSeconds } : {}),
							...(typed || !r.total
								? {}
								: {
										slicerGrams: r.total,
										slicerByPart: {},
										slicerGramsSource: 'file' as const,
										filamentGrams: Object.keys(r.fg).length ? r.fg : old.filamentGrams
									}),
							...(hasThumb ? { thumbnailPath: rel } : {})
						})
						.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, old.number)));
					if (hasThumb)
						customFiles.push(() => {
							const dest = join(uploadsDir(), rel);
							mkdirSync(dirname(dest), { recursive: true });
							cpSync(src, dest);
						});
					await tx
						.update(buildCustomPieces)
						.set({ sliced: true })
						.where(eq(buildCustomPieces.id, pieceId));
					customUpdated++;
				}
				// An uploaded plate (an earlier "Use these plates", often of an unsliced file) that is the same plate
				// as a file plate (same number, same parts, same runs) takes that file plate's own time and grams, so
				// two plates of one part do not share the learned total evenly. Typed grams and manual times stay.
				let ownFigurePlates = 0;
				let pieceParts = 0;
				if (b.arrange !== true) {
					const mine = await tx.select().from(buildPlates).where(eq(buildPlates.buildId, buildId));
					const fileRows = rows
						.filter((r) => !isCustomRow(r))
						.map((r) => ({
							number: r.pl.index,
							parts: r.slugs,
							runs: r.plan.runs,
							perPartRuns: r.plan.perPartRuns,
							row: r
						}));
					for (const f of fileRows) {
						const { pl, plan, slugs, fg, total } = f.row;
						const old = mine.find((x) => matchesOwnPlate(x, f));
						if (!old) continue;
						const typed = manualsOf(old).typedGrams;
						const grams = !typed && !!total;
						if (!(pl.estSeconds && pl.estSeconds > 0) && !grams) continue;
						await tx
							.update(buildPlates)
							.set({
								...(pl.estSeconds && pl.estSeconds > 0 ? { estSeconds: pl.estSeconds } : {}),
								...(grams
									? {
											slicerGrams: total,
											slicerByPart: plan.perPartRuns
												? Object.fromEntries(slugs.map((s) => [s, total as number]))
												: {},
											slicerGramsSource: 'file' as const,
											filamentGrams: plan.perPartRuns ? {} : fg
										}
									: {})
							})
							.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, old.number)));
						ownFigurePlates++;
					}
					// The pieces the maker confirmed in the review, on the plates the file matched (see `keepPlatePieces`).
					if (b.partPieces !== undefined)
						pieceParts = await recordKeptPieces(
							tx,
							buildId,
							view,
							matchedPlates(mine, fileRows),
							mine,
							parsePartPiecesBody(b.partPieces)
						);
				}
				if (b.arrange === true) {
					// re-read the view so the arrangement sees the new data
					const fresh = (await loadBuildViewPinned(tx, buildId, userId))!;
					const footprints = await loadFootprints(tx, fresh.build.templateId);
					const plan = await planForBuild(
						tx,
						fresh,
						footprints,
						await layoutHintFor(tx, fresh.build.templateId)
					);
					if (plan) {
						convertedRuns = await convertPlateRuns(tx, buildId, fresh);
						clearBuildThumbs(buildId);
						await writePlan(tx, buildId, plan, undefined, { parts: fresh.parts, footprints });
						arranged = true;
					}
				}
				await finishUpload();
				result = {
					plates: 0,
					skipped: 0,
					convertedRuns,
					mode,
					learned,
					arranged,
					twinPlates: [],
					warnings: [],
					customPlates: customUpdated,
					ownFigurePlates,
					pieceParts
				};
				callbackDone = true;
				return {
					kind: 'plates.template',
					payload: {
						uploadId,
						fileName: up.fileName,
						parts: learned,
						method: learnedProfiles.every((l) => l.method === 'exact') ? 'exact' : 'volume-split',
						arranged,
						convertedRuns,
						customPlates: customUpdated,
						// parts whose pieces per plate were recorded with this file (the activity formatter has no sentence for it yet)
						...(pieceParts ? { pieceParts } : {})
					}
				};
			}
			// "Use these plates" with only custom parts mapped would delete every kit plate and put nothing in
			// their place: refuse, and point at the mode that only updates the custom parts.
			if (customRows.length === rows.length && view.plates.some((p) => !isCustomPlate(p)))
				bad(
					'Only custom parts are mapped. "Use these plates" would remove the kit\'s plates; map at least one kit part too, or choose "Keep my plates, only learn times and grams" to update the custom parts.'
				);
			const convertRuns = await guardPlateReplace(tx, buildId, view, flags);
			requireConversion(view, convertRuns);

			const convertedRuns = await convertPlateRuns(tx, buildId, view);
			const manualFor = await manualTimes(
				tx,
				buildId,
				rows
					.filter((r) => !isCustomRow(r))
					.map(({ pl, slugs }) => ({ number: pl.index, parts: slugs }))
			);
			// Custom plates come out first: a custom part named by a file plate is written again at that plate's
			// number (below), the others go back after the highest number.
			const custom = await takeCustomPlates(tx, buildId);
			await tx.delete(buildPlates).where(eq(buildPlates.buildId, buildId));
			clearBuildThumbs(buildId);
			const twinPlates: ApplyResult['twinPlates'] = [];
			const warnings: string[] = [];
			const replaced = new Set<string>();
			for (const { pl, plan, slugs, fg, total } of rows) {
				if (plan.perPartRuns)
					twinPlates.push({
						plate: pl.index,
						parts: plan.parts,
						runsPerPart: plan.runs,
						totalRuns: plan.totalRuns
					});
				if (plan.warning) warnings.push(`Plate ${pl.index} (${pl.name}): ${plan.warning}`);
				const src = uploadThumbPath(uploadId, pl.index);
				const hasThumb = pl.hasThumbnail && existsSync(src);
				if (customParts.has(slugs[0]) && slugs.length === 1) {
					// A custom part's plate: the file's numbers at the file's plate number, same part, same piece.
					const slug = slugs[0];
					const pieceId = customParts.get(slug)!.custom!.pieceId;
					const old = custom.taken.get(slug);
					const manual = old
						? manualsOf(old)
						: ({ manualEstSeconds: null, manualEstSource: null } as PlateManuals);
					const rel = customThumbRel(buildId, slug);
					// grams typed on the old plate win over the file's, with their colors as they were
					const typed = manual.typedGrams;
					const keptColors =
						old && Object.keys(old.filamentGrams ?? {}).length ? old.filamentGrams : null;
					const typedTotal = typed?.slicerGrams ?? 0;
					const sumFg = Object.values(fg).reduce((a, c) => a + c, 0);
					const colors = typed
						? (keptColors ??
							(sumFg > 0 && typedTotal > 0
								? Object.fromEntries(
										Object.entries(fg).map(([k, g]) => [
											k,
											Math.round((g * typedTotal * 100) / sumFg) / 100
										])
									)
								: fg))
						: fg;
					await tx.insert(buildPlates).values({
						buildId,
						number: pl.index,
						name: pl.name,
						estSeconds: pl.estSeconds,
						// the file's "x4" hint is the maker's file, not a typed number: capped like a typed one
						runs: Math.min(plan.runs, MAX_RUNS),
						perPartRuns: false,
						parts: [slug],
						...carryManuals(manual),
						...(typed
							? {}
							: {
									slicerGrams: total,
									slicerByPart: {},
									slicerGramsSource: total ? ('file' as const) : null
								}),
						thumbnailPath: hasThumb ? rel : null,
						filamentGrams: colors,
						source: `custom:${pieceId}`
					});
					if (summary.sliced)
						await tx
							.update(buildCustomPieces)
							.set({ sliced: true })
							.where(eq(buildCustomPieces.id, pieceId));
					replaced.add(slug);
					customFiles.push(() => {
						if (hasThumb) {
							const dest = join(uploadsDir(), rel);
							mkdirSync(dirname(dest), { recursive: true });
							cpSync(src, dest);
						} else removeCustomThumb(buildId, slug);
					});
					continue;
				}
				let thumb: string | null = null;
				if (hasThumb) {
					const dest = buildThumbAbs(buildId, pl.index);
					mkdirSync(dirname(dest), { recursive: true });
					cpSync(src, dest);
					thumb = buildThumbRel(buildId, pl.index);
				}
				const manual = manualFor(pl.index, slugs);
				// grams the maker typed on the same plate win over the file's (shown as "overrides file")
				const carried = !!manual.typedGrams;
				await tx.insert(buildPlates).values({
					buildId,
					number: pl.index,
					name: pl.name,
					estSeconds: pl.estSeconds,
					runs: plan.runs,
					perPartRuns: plan.perPartRuns,
					parts: slugs,
					partPieces: prunePartPieces(slugs, piecesByPlate[pl.index]),
					...carryManuals(manual),
					...(carried
						? {}
						: {
								slicerGrams: total,
								// twins: each part's grams per run are the plate's; accounting counts them under the part's own role
								slicerByPart:
									plan.perPartRuns && total
										? Object.fromEntries(slugs.map((s) => [s, total as number]))
										: {},
								slicerGramsSource: total ? ('file' as const) : null
							}),
					thumbnailPath: thumb,
					filamentGrams: plan.perPartRuns ? {} : fg,
					source: `upload:${uploadId}`
				});
			}
			await custom.reattach(replaced);
			await tx
				.update(builds)
				.set({ plateLayout: 'upload', variantChoices: choices })
				.where(eq(builds.id, buildId));
			const learned = await storeLearned();
			await finishUpload();
			result = {
				plates: rows.length,
				skipped: summary.plates.length - rows.length,
				convertedRuns,
				mode,
				learned,
				arranged: false,
				twinPlates,
				warnings,
				customPlates: customRows.length
			};
			callbackDone = true;
			return {
				kind: 'plates.upload',
				payload: { uploadId, fileName: up.fileName, ...result, sliced: summary.sliced }
			};
		});
	} finally {
		// The files follow the commit, whatever comes after it (the SSE publish can throw), and never a rollback.
		// `callbackDone` says the callback reached its end; the upload row being `applied` says the commit
		// happened (a failure between the callback and the commit rolls that status back).
		// Nothing thrown here may escape: it would replace the error of `mutateBuild` (or turn a committed
		// apply into a failure), so the whole body is guarded and only logged.
		try {
			if (callbackDone && (await uploadApplied(db, uploadId))) {
				// A failed copy is logged and skipped (the plate row stays, its picture is missing), as for the
				// kit thumbnails; the upload folder goes last because the copies read from it.
				for (const f of customFiles) {
					try {
						f();
					} catch (e) {
						console.error('[tmt] custom plate thumbnail not written', e);
					}
				}
				if (removeUploadDir) rmSync(uploadDir(uploadId), { recursive: true, force: true });
			}
		} catch (e) {
			console.error('[tmt] upload files not cleaned up after the apply', e);
		}
	}
	return result;
}

const uploadApplied = async (db: Db, uploadId: string): Promise<boolean> =>
	(
		await first(
			db.select({ s: buildUploads.status }).from(buildUploads).where(eq(buildUploads.id, uploadId))
		)
	)?.s === 'applied';

/** "Remove" on the Files tab: forget what the build learned from a sliced file. Plates stay as they are. */
export async function forgetPrintTemplate(
	db: Db,
	buildId: string,
	userId: string
): Promise<number> {
	let n = 0;
	await mutateBuild(db, buildId, userId, async (tx) => {
		n = await clearProfiles(tx, buildId);
		return { kind: 'plates.template.forget', payload: { parts: n } };
	});
	return n;
}

/** Absolute path of a build plate's thumbnail, or null. */
export async function plateThumbnailFile(
	db: DbOrTx,
	buildId: string,
	userId: string,
	number: number
): Promise<string | null> {
	if (!(await buildAccess(db, buildId, userId))) throw new ApiError(404, 'Not found');
	const row = await first(
		db
			.select({
				p: buildPlates.thumbnailPath,
				source: buildPlates.source,
				parts: buildPlates.parts
			})
			.from(buildPlates)
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, number)))
	);
	// The path is recomputed from the plate's own number (kit plates) or custom part slug (custom plates),
	// never served as stored.
	const slug = row && isCustomSource(row.source) ? row.parts[0] : undefined;
	const expected =
		slug !== undefined
			? CUSTOM_SLUG.test(slug)
				? customThumbRel(buildId, slug)
				: null
			: buildThumbRel(buildId, number);
	if (!row?.p || !expected || row.p !== expected) return null;
	const abs = join(uploadsDir(), row.p);
	return existsSync(abs) ? abs : null;
}

// ---- arranged plates (printer-aware planner)

/**
 * Replace the build's plates with the arranger's plan for the build's printer. Parts are
 * grouped by filament and packed onto the bed (see `domain/arrange.ts`); positions are kept
 * in `build_plates.arrangement`. Print logs attached to the old plates need `convertRuns`
 * (409 otherwise), exactly like `setPlateLayout`. A started build needs `confirm: true`; a live printer job
 * refuses the call (see `guardPlateReplace`).
 */
export async function arrangeForPrinter(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown = {}
): Promise<{ plates: number; convertedRuns: number; warnings: ArrangeWarning[] }> {
	const flags = {
		convertRuns: isObj(body) && body.convertRuns === true,
		confirm: isObj(body) && body.confirm === true
	};
	let result = { plates: 0, convertedRuns: 0, warnings: [] as ArrangeWarning[] };
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		if (!view.printer) bad('Choose a printer first');
		const footprints = await loadFootprints(tx, view.build.templateId);
		const plan = (await planForBuild(
			tx,
			view,
			footprints,
			await layoutHintFor(tx, view.build.templateId)
		))!;
		const convertRuns = await guardPlateReplace(tx, buildId, view, flags);
		requireConversion(view, convertRuns);
		const convertedRuns = await convertPlateRuns(tx, buildId, view);
		clearBuildThumbs(buildId);
		const plates = await writePlan(tx, buildId, plan, undefined, {
			parts: view.parts,
			footprints
		});
		result = { plates, convertedRuns, warnings: plan.result.warnings };
		return {
			kind: 'plates.arrange',
			payload: {
				printer: view.printer!.name,
				plates,
				convertedRuns,
				warnings: plan.result.warnings.length
			}
		};
	});
	return result;
}

/**
 * Plates that are not arranged (a MakeGood layout, or the file's plates as sliced) no longer match when a
 * part was recolored since the print template was learned and its plate now has other colors than it was
 * sliced with. Only meaningful with a printer (re-arranging needs one).
 */
export function templateColorsChanged(view: BuildView): boolean {
	if (!view.printer || !view.printTemplate) return false;
	const profiles = view.partProfiles ?? {};
	const roleOf = new Map(view.parts.map((p) => [p.slug, p.role]));
	for (const pl of view.plates) {
		const now = new Set<string>();
		const was = new Set<string>();
		for (const slug of pl.parts) {
			const pr = profiles[slug];
			const role = roleOf.get(slug);
			if (!pr || !role) continue;
			now.add(role);
			was.add(pr.learnedRole ?? role);
		}
		if (now.size !== was.size || [...now].some((r) => !was.has(r))) return true;
	}
	return false;
}

/** A stored arrangement item the exporter can read: an object with a slug and a piece index. */
const validItem = (i: unknown): boolean =>
	typeof i === 'object' &&
	i !== null &&
	typeof (i as { slug?: unknown }).slug === 'string' &&
	typeof (i as { piece?: unknown }).piece === 'number';

export async function buildArrangement(
	db: DbOrTx,
	buildId: string,
	userId: string
): Promise<ArrangementInfo> {
	return (await arrangementWithPlan(db, buildId, userId)).info;
}

/**
 * `buildArrangement` and the fresh plan it compared with, planned at most once per request (`plan()` is
 * lazy and remembered). The export reads the info without the "fresh" summary (`summary: false`) and takes
 * `plan()` only when it needs a fresh arrangement, so it never plans twice.
 */
export async function arrangementWithPlan(
	db: DbOrTx,
	buildId: string,
	userId: string,
	opts: { summary?: boolean } = {}
): Promise<{ info: ArrangementInfo; plan: () => Promise<Plan | null> }> {
	const view = await loadBuildViewPinned(db, buildId, userId);
	if (!view) throw new ApiError(404, 'Not found');
	const row = await first(db.select().from(builds).where(eq(builds.id, buildId)));
	const raw = (
		await db
			.select()
			.from(buildPlates)
			.where(eq(buildPlates.buildId, buildId))
			.orderBy(asc(buildPlates.number))
	)
		.filter((p) => p.source === ARRANGED_SOURCE && p.arrangement)
		.map((p) => p.arrangement as unknown);
	// Corrupt stored data (an arrangement that is not an object, a null or non-object item, items
	// or parts that are not lists) is treated like a legacy arrangement: the plates are shown
	// without the bad parts, `stale` is set, and the export re-arranges flat.
	let corrupt = false;
	const stored: ArrangedPlate[] = [];
	for (const a of raw) {
		if (typeof a !== 'object' || a === null) {
			corrupt = true;
			continue;
		}
		const pl = a as ArrangedPlate;
		const itemsOk = Array.isArray(pl.items) && pl.items.every(validItem);
		const partsOk = Array.isArray(pl.parts) && pl.parts.every((x) => typeof x === 'string');
		if (!itemsOk || !partsOk) corrupt = true;
		stored.push({
			...pl,
			items: Array.isArray(pl.items) ? pl.items.filter(validItem) : [],
			parts: Array.isArray(pl.parts) ? pl.parts.filter((x) => typeof x === 'string') : []
		});
	}
	// Outlines for the diagram: only what is on the plates; computed once, then cached in the row.
	const onPlates = new Set(stored.flatMap((pl) => pl.parts));
	await ensureSilhouettes(db, view.build.templateId, onPlates);
	const footprints = await loadFootprints(db, view.build.templateId);
	const hint = await layoutHintFor(db, view.build.templateId);
	let current: Promise<Plan | null> | undefined;
	const plan = () => (current ??= planForBuild(db, view, footprints, hint));
	// Plates stored before the kit layout came first were planned by the plain arranger: they are
	// "stale" only when that planner would now plan something else (a color or variant change), never
	// just because the planner changed. Their numbers and plates stay as they are.
	// Plates stored by planner 2 (before run plates and joins) are compared with that planner's rules.
	const storedV =
		stored.length && stored.every((pl) => pl.v === stored[0].v) ? stored[0].v : undefined;
	const compare =
		stored.length === 0 || storedV === PLANNER_VERSION
			? await plan()
			: storedV === 2 || storedV === 3
				? await planForBuild(db, view, footprints, hint, storedV)
				: planArrangement(view, footprints, hint, undefined, 'legacy');
	const fresh = opts.summary === false ? null : await plan();
	const used: Record<string, PrintFootprint> = {};
	for (const pl of stored)
		for (const s of pl.parts) {
			const fp = footprints.get(s);
			if (fp)
				used[s] = {
					...fp,
					groups: undefined,
					pieces: fp.pieces.map((pc) => ({ ...pc, sil: undefined }))
				};
		}
	const silhouettes: Record<string, Silhouette> = {};
	const plates = stored.map((pl) => ({
		...pl,
		items: pl.items.map((it) => {
			if (typeof it !== 'object' || it === null) return it; // corrupt stored data: pass through
			const pc = footprints.get(it.slug)?.pieces[it.piece];
			if (!pc?.sil) return it;
			const key = `${it.slug}:${it.piece}`;
			silhouettes[key] = pc.sil.profile;
			return { ...it, sil: key };
		})
	}));
	const info: ArrangementInfo = {
		printer: view.printer,
		layout: row?.plateLayout ?? null,
		plates,
		silhouettes,
		fresh: fresh
			? {
					plates: fresh.result.plates.length,
					warnings: fresh.result.warnings,
					unsized: fresh.unsized
				}
			: null,
		stale:
			corrupt ||
			// arrangements stored before the 3D re-orientation code was removed carry a legacy `pose`
			stored.some((pl) =>
				pl.items.some((i) => typeof i === 'object' && i !== null && 'pose' in i)
			) ||
			(row?.plateLayout === ARRANGED_LAYOUT &&
				!!compare &&
				signature(compare.result.plates) !== signature(stored)) ||
			(row?.plateLayout !== ARRANGED_LAYOUT && !!view.printer && templateColorsChanged(view)),
		template: view.printTemplate
			? { fileName: view.printTemplate.fileName, printer: view.printTemplate.printer }
			: null,
		hasPlateRuns: hasPlateRuns(view),
		footprints: used
	};
	return { info, plan };
}
