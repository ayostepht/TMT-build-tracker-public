/**
 * Per-object cost of a plate from its G-code, in the form the review screen and the print template
 * use (`ExactObject`), plus the small JSON entry a browser writes into a slimmed 3MF.
 *
 * Shared by the server (`server/threemf/gcode-stats.ts` scans the G-code it received) and the
 * browser (`client/threemf-slim-core.ts` scans a file too big to upload, then sends only the
 * numbers). Both go through `exactFromScan`, so the same G-code gives the same numbers on either
 * side. Pure: no Node, DB or Svelte imports.
 */
import { cleanText, OBJECT_NAME_MAX } from './file-text.ts';
import type { GcodeObjectResult } from './gcode-objects.ts';
import type { ExactObject } from './threemf.ts';

/** Max inflated bytes scanned from one plate's G-code. */
export const GCODE_ENTRY_MAX_BYTES = 1024 * 1024 * 1024;
/** Max inflated G-code bytes scanned from one upload, over all plates. */
export const GCODE_TOTAL_MAX_BYTES = 4 * 1024 * 1024 * 1024;

const TAIL = /_id_\d+_copy_\d+$/i;
export const stripCopyTail = (name: string) => name.replace(TAIL, '').trim();

/**
 * An object name of a plate's G-code as stored: cleaned like the 3MF reader cleans object names, with the
 * same cap (`OBJECT_NAME_MAX`), so a long name is cut at the same place on both sides and still pairs with its
 * object (the print template pairs by the letters and digits of the name). The copy tail goes before the cap,
 * so a long name does not lose its tail by accident. Empty when nothing printable is left.
 */
export const exactName = (raw: string) =>
	cleanText(stripCopyTail(cleanText(raw, 4096)), OBJECT_NAME_MAX);

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * What a plate's scan says per object name (copies added up, `_id_N_copy_M` tail stripped, G-code's
 * 0-based tools turned into the 3MF's 1-based filament keys). Null when the G-code names no objects.
 */
export function exactFromScan(res: GcodeObjectResult): ExactObject[] | null {
	if (!res.hasMarkers) return null;
	const merged = new Map<string, ExactObject>();
	for (const [raw, cost] of res.objects) {
		if (!raw) continue;
		const name = exactName(raw);
		if (!name) continue;
		const cur = merged.get(name) ?? { name, seconds: 0, mm: {} };
		cur.seconds += cost.seconds;
		for (const [tool, mm] of Object.entries(cost.mmByTool)) {
			const idx = String(Number(tool) + 1); // G-code tools are 0-based, the 3MF's filaments 1-based
			cur.mm[idx] = (cur.mm[idx] ?? 0) + mm;
		}
		merged.set(name, cur);
	}
	if (!merged.size) return null;
	return [...merged.values()].map((o) => ({
		name: o.name,
		seconds: round1(o.seconds),
		mm: Object.fromEntries(Object.entries(o.mm).map(([k, v]) => [k, round1(v)]))
	}));
}

// ---- the measurements entry of a slimmed 3MF --------------------------------------------------

/** Where a slimmed file keeps the measurements (a stored zip entry). */
export const GCODE_STATS_ENTRY = 'Metadata/tmt_gcode_stats.json';
export const GCODE_STATS_VERSION = 1;
/** The server reads at most this many inflated bytes of the entry; a larger one is ignored. */
export const GCODE_STATS_MAX_BYTES = 1024 * 1024;

const MAX_PLATES = 128;
const MAX_OBJECTS = 1000;
const MAX_FILAMENTS = 32;
/** A plate runs for at most 30 days; a filament runs at most 10 km. Anything above is not a print. */
const MAX_SECONDS = 30 * 86400;
const MAX_MM = 10_000_000;

export type GcodeStatsPlates = Map<number, ExactObject[]>;

/** The entry's bytes for the measured plates (plate index -> objects). */
export function encodeGcodeStats(plates: GcodeStatsPlates): Uint8Array {
	const body = {
		v: GCODE_STATS_VERSION,
		plates: [...plates.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([index, exact]) => ({ index, exact }))
	};
	return new TextEncoder().encode(JSON.stringify(body));
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, max: number): v is number =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

/**
 * Reads the measurements entry of a slimmed 3MF. Its bytes come from an upload, so they are as
 * untrusted as G-code a stranger wrote: strict size, shape and number checks, names cleaned and
 * capped. Anything off (unknown version, wrong shape, a NaN or negative or absurd number, a
 * duplicate plate, too many items) returns null: no exact data, volume shares as for any file.
 * Never throws.
 */
export function parseGcodeStats(bytes: Uint8Array): GcodeStatsPlates | null {
	try {
		if (bytes.length === 0 || bytes.length > GCODE_STATS_MAX_BYTES) return null;
		const root: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!isRecord(root) || root.v !== GCODE_STATS_VERSION || !Array.isArray(root.plates))
			return null;
		if (root.plates.length > MAX_PLATES) return null;
		const out: GcodeStatsPlates = new Map();
		for (const p of root.plates) {
			if (!isRecord(p) || !Array.isArray(p.exact)) return null;
			const index = p.index;
			if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > 9999)
				return null;
			if (out.has(index) || p.exact.length > MAX_OBJECTS) return null;
			const merged = new Map<string, ExactObject>();
			for (const o of p.exact) {
				if (!isRecord(o) || typeof o.name !== 'string' || !isRecord(o.mm)) return null;
				if (!num(o.seconds, MAX_SECONDS)) return null;
				const name = exactName(o.name);
				if (!name) return null;
				const keys = Object.keys(o.mm);
				if (keys.length > MAX_FILAMENTS) return null;
				const cur = merged.get(name) ?? { name, seconds: 0, mm: {} };
				cur.seconds += o.seconds;
				for (const k of keys) {
					const v = o.mm[k];
					if (!/^[1-9]\d?$/.test(k) || !num(v, MAX_MM)) return null;
					cur.mm[k] = (cur.mm[k] ?? 0) + v;
				}
				merged.set(name, cur);
			}
			const exact = [...merged.values()].map((o) => ({
				name: o.name,
				seconds: round1(Math.min(o.seconds, MAX_SECONDS)),
				mm: Object.fromEntries(
					Object.entries(o.mm).map(([k, v]) => [k, round1(Math.min(v, MAX_MM))])
				)
			}));
			if (exact.length) out.set(index, exact);
		}
		return out;
	} catch {
		return null;
	}
}
