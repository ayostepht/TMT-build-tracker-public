/**
 * Streaming 3MF reader for slicer project files (Milestone 5).
 *
 * Supports Bambu Studio and the OrcaSlicer family (Elegoo Slicer, ...) project
 * files, which share the `Metadata/` layout (`model_settings.config`,
 * `slice_info.config` when sliced, `project_settings.config` JSON, `plate_N.png`
 * thumbnails), and plain 3MF files (objects only, read from `3D/3dmodel.model`).
 *
 * Files on disk are read through their central directory (`zipfile.ts`): only the wanted
 * entries are ever read or inflated (neither `3D/Objects/*` geometry nor the `plate_N.gcode`
 * of a sliced project, which can be hundreds of MB), each with a size cap, in flat memory.
 * Other sources (HTTP bodies, buffers) are streamed with fflate's `Unzip`, which buffers
 * unwanted entries that use data descriptors, so keep big inputs on disk.
 */
import { Unzip, UnzipInflate, UnzipPassThrough, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { BAD_ZIP_MESSAGE, MAX_UNWANTED_BUFFER, entryChunks, readZipDirectory } from './zipfile';
import { cleanText, OBJECT_NAME_MAX, PLATE_NAME_MAX } from '#lib/domain/file-text.ts';
import { MAX_PRINT_SECONDS } from '#lib/domain/format.ts';
import {
	decodeEntities,
	MAX_FILE_GRAMS,
	runsHintFromName,
	type ThreeMfFilament,
	type ThreeMfObject,
	type ThreeMfPlate,
	type ThreeMfSummary
} from '#lib/domain/threemf.ts';

export class ThreeMfError extends Error {}

/** Text taken from the file (a zip entry name, a library message) as it is quoted in a warning or an error. */
const shown = (s: string) => cleanText(s, 120);
/** Longest `app` (the slicer's name) and printer name kept. */
const APP_NAME_MAX = 80;
const PRINTER_NAME_MAX = 120;
/** Longest object id kept (the id is part of the mapping key `<plate>:<id>`). */
const OBJECT_ID_MAX = 40;

/** Highest plate number a file may use (plate numbers are stored as small integers). */
const MAX_PLATE_NUMBER = 9999;

export interface ParseLimits {
	/** Max inflated size of a config entry (model_settings, slice_info, project_settings). */
	maxConfigBytes: number;
	/** Max inflated size of the XML config entries, which are parsed on the main thread. */
	maxXmlConfigBytes: number;
	/** Max inflated size of one thumbnail PNG; larger ones are dropped with a warning. */
	maxThumbBytes: number;
	/** Max inflated bytes scanned from `3D/3dmodel.model`. */
	maxModelBytes: number;
	/** Max zip entries looked at. */
	maxEntries: number;
	/** Max total bytes kept in memory across all retained entries (configs + thumbnails). */
	maxRetainedBytes: number;
	/** Max plate thumbnails kept; a thumbnail's plate number must be within 1..maxThumbs too. */
	maxThumbs: number;
	/** Max total inflated bytes read from one upload, over all entries. */
	maxInflatedBytes: number;
}
export const DEFAULT_LIMITS: ParseLimits = {
	// real sliced projects have configs of tens to hundreds of KB
	maxConfigBytes: 8 * 1024 * 1024,
	// parsing costs up to ~0.4 s per MB on the main thread; real ones are well under 1 MB
	maxXmlConfigBytes: 2 * 1024 * 1024,
	maxThumbBytes: 8 * 1024 * 1024,
	maxModelBytes: 512 * 1024 * 1024,
	// real projects have tens to a few hundred entries
	maxEntries: 5_000,
	maxRetainedBytes: 48 * 1024 * 1024,
	maxThumbs: 64,
	maxInflatedBytes: 1024 * 1024 * 1024
};

const CONFIGS = new Set([
	'Metadata/model_settings.config',
	'Metadata/slice_info.config',
	'Metadata/project_settings.config',
	'Metadata/Slic3r_PE_model.config'
]);
const THUMB_RE = /^Metadata\/plate_(\d+)(_small)?\.png$/;
const MODEL = '3D/3dmodel.model';

type Source = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

interface Raw {
	configs: Map<string, Uint8Array>;
	thumbs: Map<string, Uint8Array>;
	model: ModelScan;
	warnings: string[];
	/** Bytes kept in `configs` + `thumbs`. */
	retained: number;
	/** Inflated bytes read so far over all entries. */
	inflated: number;
}
interface ModelScan {
	app: string | null;
	objects: Map<string, { name: string | null }>;
	items: string[]; // objectid per build item, in order
	truncated: boolean;
}

function attrs(tag: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of tag.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
	return out;
}

/** Incremental scan of 3dmodel.model for objects, build items and the Application metadata, without keeping the (possibly huge) text. */
function makeModelScanner(scan: ModelScan, maxBytes: number) {
	const decoder = new TextDecoder();
	let tail = '';
	let seen = 0;
	const handle = (text: string) => {
		for (const m of text.matchAll(
			/<(object|item)\b[^>]*>|<metadata\b[^>]*name="Application"[^>]*>([^<]*)</g
		)) {
			if (m[2] !== undefined) {
				scan.app ??= cleanText(decodeEntities(m[2]), APP_NAME_MAX) || null;
			} else if (m[1] === 'object') {
				const a = attrs(m[0]);
				if (a.id && a.type !== 'support' && a.type !== 'solidsupport')
					scan.objects.set(a.id, { name: a.name ? decodeEntities(a.name) : null });
			} else {
				const a = attrs(m[0]);
				if (a.objectid) scan.items.push(a.objectid);
			}
		}
	};
	return {
		/** Returns false once the byte budget is spent. */
		push(chunk: Uint8Array, final: boolean): boolean {
			seen += chunk.length;
			let buf = tail + decoder.decode(chunk, { stream: !final });
			tail = '';
			if (!final) {
				const lt = buf.lastIndexOf('<');
				if (lt >= 0) {
					const seg = buf.slice(lt);
					if (!seg.includes('>') || (/^<metadata\b/.test(seg) && !seg.includes('</metadata>'))) {
						tail = seg;
						buf = buf.slice(0, lt);
					}
				}
			}
			handle(buf);
			if (seen > maxBytes) {
				scan.truncated = true;
				return false;
			}
			return true;
		}
	};
}

type EntrySink = (err: Error | null, chunk: Uint8Array, final: boolean) => 'stop' | undefined;

function newRaw(): Raw {
	return {
		configs: new Map(),
		thumbs: new Map(),
		model: { app: null, objects: new Map(), items: [], truncated: false },
		warnings: [],
		retained: 0,
		inflated: 0
	};
}

/** The reader for one zip entry, or null when the entry is not wanted (then it is never inflated). */
function entrySink(
	name: string,
	raw: Raw,
	limits: ParseLimits,
	fail: (e: Error) => void
): EntrySink | null {
	const isConfig = CONFIGS.has(name);
	const thumbN = THUMB_RE.exec(name);
	const isThumb = thumbN !== null;
	const isModel = name === MODEL;
	if (!isConfig && !isThumb && !isModel) return null;
	if (isThumb) {
		const n = Number(thumbN[1]);
		if (!(n >= 1 && n <= limits.maxThumbs)) return null; // not a plate of this project
		if (raw.thumbs.has(name) || raw.thumbs.size >= limits.maxThumbs * 2) return null;
	}
	const cap = configCap(name, limits) ?? limits.maxThumbBytes;
	const scanner = isModel ? makeModelScanner(raw.model, limits.maxModelBytes) : null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	let dead = false;
	return (err, chunk, final) => {
		if (dead) return undefined;
		if (err) {
			fail(new ThreeMfError(`Cannot read ${shown(name)}: ${shown(err.message)}`));
			dead = true;
			return 'stop';
		}
		raw.inflated += chunk.length;
		if (raw.inflated > limits.maxInflatedBytes) {
			fail(new ThreeMfError('The 3MF holds too much data to read'));
			dead = true;
			return 'stop';
		}
		if (scanner) {
			if (!scanner.push(chunk, final)) {
				dead = true;
				raw.warnings.push(`${shown(name)} is very large; only its start was read`);
				return 'stop';
			}
			return undefined;
		}
		size += chunk.length;
		if (size > cap) {
			dead = true;
			if (isConfig) fail(new ThreeMfError(`${shown(name)} is too large to read`));
			else raw.warnings.push(`Skipped oversized thumbnail ${shown(name)}`);
			return 'stop';
		}
		if (raw.retained + size > limits.maxRetainedBytes) {
			fail(new ThreeMfError('The 3MF holds too much configuration data to read'));
			dead = true;
			return 'stop';
		}
		chunks.push(chunk);
		if (final) {
			raw.retained += size;
			const buf = new Uint8Array(size);
			let o = 0;
			for (const c of chunks) {
				buf.set(c, o);
				o += c.length;
			}
			(isConfig ? raw.configs : raw.thumbs).set(name, buf);
		}
		return undefined;
	};
}

async function readRaw(source: Source, limits: ParseLimits): Promise<Raw> {
	const raw = newRaw();
	let entries = 0;
	let failure: Error | null = null;
	const fail = (e: Error) => {
		failure ??= e;
	};

	let sinceEntry = 0; // bytes pushed since an entry last produced data or began
	const uz = new Unzip((file) => {
		if (failure) return;
		sinceEntry = 0;
		if (++entries > limits.maxEntries) {
			fail(new ThreeMfError('The 3MF has too many entries'));
			return;
		}
		const sink = entrySink(file.name, raw, limits, fail);
		if (!sink) return; // never started, so never inflated
		file.ondata = (err, chunk, final) => {
			sinceEntry = 0;
			if (sink(err, chunk, final) === 'stop') file.terminate();
		};
		file.start();
	});
	uz.register(UnzipInflate);
	uz.register(UnzipPassThrough);

	try {
		for await (const chunk of source as AsyncIterable<Uint8Array>) {
			uz.push(chunk);
			sinceEntry += chunk.length;
			if (sinceEntry > MAX_UNWANTED_BUFFER)
				fail(new ThreeMfError('This 3MF holds too much data the reader cannot skip'));
			if (failure) break;
		}
		if (!failure) uz.push(new Uint8Array(0), true);
	} catch (e) {
		failure ??= new ThreeMfError(
			`This does not look like a valid 3MF (zip) file: ${(e as Error).message}`
		);
	}
	if (failure) throw failure;
	return raw;
}

/**
 * Same result from a file on disk through its central directory: only the wanted entries are
 * read, so G-code, meshes and the size of the file cost nothing (see `zipfile.ts`).
 * Throws a ThreeMfError when the directory cannot be read.
 */
async function readRawFromFile(path: string, limits: ParseLimits): Promise<Raw> {
	let dir;
	try {
		dir = await readZipDirectory(path);
	} catch {
		// never fall back to the push parser for a file on disk: it buffers what it does not want
		throw new ThreeMfError(BAD_ZIP_MESSAGE);
	}
	if (dir.length > limits.maxEntries) throw new ThreeMfError('The 3MF has too many entries');
	const raw = newRaw();
	let failure: Error | null = null;
	for (const e of dir) {
		const sink = entrySink(e.name, raw, limits, (f) => (failure ??= f));
		if (!sink) continue;
		try {
			let any = false;
			for await (const chunk of entryChunks(path, e, entryCap(e.name, limits))) {
				any = true;
				if (sink(null, chunk, false) === 'stop') break;
			}
			// the sinks need a final marker; an empty last chunk closes the entry
			if (any || e.csize === 0) sink(null, new Uint8Array(0), true);
		} catch (err) {
			failure ??= new ThreeMfError(
				`Cannot read ${shown(e.name)}: ${shown((err as Error).message)}`
			);
		}
		if (failure) throw failure;
	}
	return raw;
}

function configCap(name: string, limits: ParseLimits): number | null {
	if (!CONFIGS.has(name)) return null;
	return name === 'Metadata/project_settings.config'
		? limits.maxConfigBytes
		: limits.maxXmlConfigBytes;
}

/** Largest inflated size ever wanted from an entry (the zip's declared size is not trusted). */
function entryCap(name: string, limits: ParseLimits): number {
	if (name === MODEL) return limits.maxModelBytes + (1 << 20);
	return (configCap(name, limits) ?? limits.maxThumbBytes) + (1 << 20);
}

const xml = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@',
	parseAttributeValue: false,
	parseTagValue: false,
	htmlEntities: true,
	isArray: (n) =>
		[
			'object',
			'part',
			'volume',
			'plate',
			'model_instance',
			'metadata',
			'filament',
			'header_item'
		].includes(n)
});

type XNode = Record<string, unknown>;
const asArr = <T>(v: T | T[] | undefined | null): T[] =>
	Array.isArray(v) ? v : v == null ? [] : [v];
function meta(node: unknown): Record<string, string> {
	const m: Record<string, string> = {};
	for (const e of asArr<XNode>((node as XNode)?.metadata as XNode[])) {
		const k = e['@key'];
		if (typeof k === 'string') m[k] = String(e['@value'] ?? '');
	}
	return m;
}
const num = (v: unknown): number | null => {
	if (v === undefined || v === null || v === '') return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

function parseXml(bytes: Uint8Array, what: string): XNode {
	try {
		return xml.parse(strFromU8(bytes)) as XNode;
	} catch (e) {
		throw new ThreeMfError(`Cannot parse ${what}: ${shown((e as Error).message)}`);
	}
}

function normColor(c: unknown): string | null {
	if (typeof c !== 'string') return null;
	const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c.trim());
	return m ? `#${m[1].toUpperCase()}` : null;
}

function filamentName(settingsId: unknown): string | undefined {
	if (typeof settingsId !== 'string' || !settingsId) return undefined;
	return cleanText(settingsId.split('@')[0], OBJECT_NAME_MAX) || undefined;
}

/**
 * Seconds a file states for a plate, whole and from 1 second to 30 days; anything else (negative, zero,
 * fractions that round to 0, huge) is not a print time and becomes null, never an error.
 */
export function fileSeconds(v: number | null): number | null {
	if (v === null || !Number.isFinite(v)) return null;
	const r = Math.round(v);
	return r >= 1 && r <= MAX_PRINT_SECONDS ? r : null;
}

/** Grams a file states for a plate or a filament: finite, from 0 to `MAX_FILE_GRAMS`; anything else is null. */
export function fileGrams(v: number | null): number | null {
	return v !== null && Number.isFinite(v) && v >= 0 && v <= MAX_FILE_GRAMS ? v : null;
}

/**
 * Collapses objects with the same name and filament into one with a count. Names are cleaned here, once, for
 * every kind of file (control and invisible characters out, `OBJECT_NAME_MAX` characters at most).
 */
function mergeObjects(
	list: { id: string; name: string; filamentIndex: number | null }[]
): ThreeMfObject[] {
	const byKey = new Map<string, ThreeMfObject>();
	const ids = new Set<string>();
	for (const o of list) {
		// the id becomes part of the mapping key (`<plate>:<id>`): cleaned, at most 40 characters, never empty,
		// and unique on the plate even when two raw ids clean to the same text (numeric and name ids that were
		// already clean are unchanged)
		const base = cleanText(o.id, OBJECT_ID_MAX) || 'object';
		const name = cleanText(o.name, OBJECT_NAME_MAX) || `Object ${base}`;
		const key = `${name}\u0000${o.filamentIndex ?? ''}`;
		const cur = byKey.get(key);
		if (cur) {
			cur.count += 1;
			continue;
		}
		let id = base;
		for (let n = 2; ids.has(id); n++) id = `${base.slice(0, OBJECT_ID_MAX - 4)}~${n}`;
		ids.add(id);
		byKey.set(key, { id, name, filamentIndex: o.filamentIndex, count: 1 });
	}
	return [...byKey.values()];
}

function buildProject(raw: Raw): ThreeMfSummary {
	const get = (n: string) => raw.configs.get(n);
	let ps: Record<string, unknown> = {};
	try {
		ps = JSON.parse(strFromU8(get('Metadata/project_settings.config')!));
	} catch {
		raw.warnings.push(
			'project_settings.config could not be read; printer and filament details are missing'
		);
	}
	const ms = (parseXml(get('Metadata/model_settings.config')!, 'model_settings.config').config ??
		{}) as XNode;
	const sliceBytes = get('Metadata/slice_info.config');
	const si = (sliceBytes ? (parseXml(sliceBytes, 'slice_info.config').config ?? {}) : {}) as XNode;

	const types = asArr(ps.filament_type as string | string[]);
	const colours = asArr(ps.filament_colour as string | string[]);
	const ids = asArr(ps.filament_settings_id as string | string[]);
	const filaments: ThreeMfFilament[] = types.map((type, i) => ({
		index: i + 1,
		type: cleanText(String(type), OBJECT_NAME_MAX),
		color: normColor(colours[i]),
		...(filamentName(ids[i]) ? { name: filamentName(ids[i]) } : {})
	}));

	const objects = new Map<string, { name: string; filamentIndex: number | null }>();
	for (const o of asArr<XNode>(ms.object as XNode[])) {
		const m = meta(o);
		const sub = asArr<XNode>((o.part ?? o.volume) as XNode[]);
		const firstPart = sub[0] ? meta(sub[0]) : {};
		objects.set(String(o['@id']), {
			name: decodeEntities(m.name || firstPart.name || `Object ${o['@id']}`),
			filamentIndex: num(m.extruder) ?? num(firstPart.extruder)
		});
	}

	const sliced = new Map<
		string,
		{
			estSeconds: number | null;
			grams: number | null;
			fg: Record<string, number>;
			objects: { id: string; name: string; filamentIndex: number | null }[];
		}
	>();
	for (const p of asArr<XNode>(si.plate as XNode[])) {
		const m = meta(p);
		const fg: Record<string, number> = {};
		for (const f of asArr<XNode>(p.filament as XNode[])) {
			const g = fileGrams(num(f['@used_g']));
			// the id is a filament slot number: anything else is not a slot and is skipped
			const slot = String(f['@id'] ?? '');
			if (/^\d{1,3}$/.test(slot) && g !== null && g > 0) fg[slot] = g;
		}
		const sum = Object.values(fg).reduce((a, b) => a + b, 0);
		// Elegoo/Orca 2.4 sliced exports leave the plates in model_settings.config without model
		// instances; the objects are then only listed here (`identify_id`, name with an `_id_N_copy_N` tail).
		const objects = asArr<XNode>(p.object as XNode[])
			.filter((o) => o['@skipped'] !== 'true')
			.map((o) => ({
				id: String(o['@identify_id'] ?? o['@id'] ?? o['@name']),
				name: decodeEntities(String(o['@name'] ?? ''))
					.replace(/_id_\d+_copy_\d+$/i, '')
					.trim(),
				filamentIndex: null
			}))
			.filter((o) => o.name);
		sliced.set(String(m.index), {
			estSeconds: fileSeconds(num(m.prediction)),
			grams: fileGrams(num(m.weight)) ?? fileGrams(sum > 0 ? Math.round(sum * 100) / 100 : null),
			fg,
			objects
		});
	}

	const plates: ThreeMfPlate[] = asArr<XNode>(ms.plate as XNode[])
		.map((p) => {
			const m = meta(p);
			const index = num(m.plater_id) ?? 0;
			// Zero, negative or missing numbers are not plates (dropped below). Anything else must be a plain
			// plate number: it becomes the stored plate number, so a fraction or a huge value would only fail
			// later in the database.
			if (index > 0 && (!Number.isSafeInteger(index) || index > MAX_PLATE_NUMBER))
				throw new ThreeMfError(
					`The file numbers a plate "${String(m.plater_id).slice(0, 20)}". Plate numbers must be whole numbers from 1 to ${MAX_PLATE_NUMBER}; save the project again from the slicer.`
				);
			const s = sliced.get(String(index));
			let list: { id: string; name: string; filamentIndex: number | null }[] = asArr<XNode>(
				p.model_instance as XNode[]
			).flatMap((mi) => {
				const o = objects.get(meta(mi).object_id);
				return o ? [{ id: meta(mi).object_id, ...o }] : [];
			});
			if (!list.length && s?.objects.length) list = s.objects;
			// the name is stored and shown as the file wrote it, so it is cleaned here once (control and bidi
			// characters out, 80 characters at most) for every consumer of the summary
			const name =
				cleanText(decodeEntities(m.plater_name || ''), PLATE_NAME_MAX) || `Plate ${index}`;
			const base = (m.thumbnail_file || '').split('/').pop() || '';
			const thumb =
				raw.thumbs.get(`Metadata/${base}`) ??
				raw.thumbs.get(`Metadata/plate_${index}.png`) ??
				raw.thumbs.get(`Metadata/plate_${index}_small.png`);
			return {
				index,
				name,
				runsHint: runsHintFromName(name),
				estSeconds: s?.estSeconds ?? null,
				grams: s?.grams ?? null,
				filamentGrams: s?.fg ?? {},
				...(thumb ? { thumbnail: thumb } : {}),
				objects: mergeObjects(list)
			};
		})
		.filter((p) => p.index > 0)
		.sort((a, b) => a.index - b.index);
	for (let i = 1; i < plates.length; i++)
		if (plates[i].index === plates[i - 1].index)
			throw new ThreeMfError(
				`The file lists plate ${plates[i].index} twice. Save the project again from the slicer.`
			);

	const printer =
		(typeof ps.printer_model === 'string' && ps.printer_model) ||
		(typeof ps.printer_settings_id === 'string' &&
			ps.printer_settings_id.replace(/\s*\d*\.?\d+\s*nozzle\s*$/i, '').trim()) ||
		null;
	return {
		app: raw.model.app,
		kind: 'project',
		sliced: plates.some((p) => p.estSeconds !== null || p.grams !== null),
		printer: cleanText(printer, PRINTER_NAME_MAX) || null,
		nozzle: num(asArr(ps.nozzle_diameter as string | string[])[0]),
		layerHeight: num(ps.layer_height),
		filaments,
		plates,
		warnings: raw.warnings
	};
}

function buildPlain(raw: Raw): ThreeMfSummary {
	const prusaNames = new Map<string, string>();
	const prusa = raw.configs.get('Metadata/Slic3r_PE_model.config');
	if (prusa) {
		for (const m of strFromU8(prusa).matchAll(
			/<object\b[^>]*\bid="([^"]+)"[^>]*>\s*<metadata\b[^>]*key="name"[^>]*value="([^"]*)"/g
		))
			prusaNames.set(m[1], decodeEntities(m[2]));
	}
	const m = raw.model;
	const ids = m.items.length ? m.items : [...m.objects.keys()];
	const list = ids.map((id) => ({
		id,
		name: prusaNames.get(id) ?? m.objects.get(id)?.name ?? `Object ${id}`,
		filamentIndex: null
	}));
	if (m.truncated)
		raw.warnings.push('Only the start of the model was scanned, so some objects may be missing');
	return {
		app: m.app,
		kind: 'plain',
		sliced: false,
		printer: null,
		nozzle: null,
		layerHeight: null,
		filaments: [],
		plates: list.length
			? [
					{
						index: 1,
						name: 'All objects',
						runsHint: 1,
						estSeconds: null,
						grams: null,
						filamentGrams: {},
						objects: mergeObjects(list)
					}
				]
			: [],
		warnings: raw.warnings
	};
}

/** Parses a 3MF from any chunk source (HTTP body, file stream, buffer). */
export async function parseThreeMf(
	source: Source,
	limits: Partial<ParseLimits> = {},
	prepared?: Raw
): Promise<ThreeMfSummary> {
	const raw = prepared ?? (await readRaw(source, { ...DEFAULT_LIMITS, ...limits }));
	const isProject =
		raw.configs.has('Metadata/model_settings.config') &&
		raw.configs.has('Metadata/project_settings.config');
	if (!isProject && !raw.model.objects.size && !raw.model.items.length)
		throw new ThreeMfError('No model found: this is not a 3MF slicer file');
	return isProject ? buildProject(raw) : buildPlain(raw);
}

export function parseThreeMfBytes(bytes: Uint8Array, limits?: Partial<ParseLimits>) {
	return parseThreeMf([bytes], limits);
}

export async function parseThreeMfFile(path: string, limits?: Partial<ParseLimits>) {
	const all = { ...DEFAULT_LIMITS, ...limits };
	return parseThreeMf([], all, await readRawFromFile(path, all));
}
