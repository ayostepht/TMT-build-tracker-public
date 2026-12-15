/**
 * Per-object print cost from the G-code inside a sliced 3MF (`Metadata/plate_N.gcode`).
 *
 * Each plate's G-code entry is stream-inflated through the zip's central directory in 1 MB chunks and fed to
 * the incremental `GcodeObjectScanner`; nothing but the running totals is kept, so a 340 MB project with
 * 24 plates of 90 MB G-code each costs time (seconds) but no memory. Plates run one after another under a
 * time budget; a plate that is not reached keeps no `exact` data and falls back to volume shares later.
 */
import { GcodeObjectScanner } from '#lib/domain/gcode-objects.ts';
import {
	GCODE_ENTRY_MAX_BYTES,
	GCODE_STATS_ENTRY,
	GCODE_STATS_MAX_BYTES,
	GCODE_TOTAL_MAX_BYTES,
	exactFromScan,
	parseGcodeStats,
	stripCopyTail,
	type GcodeStatsPlates
} from '#lib/domain/gcode-exact.ts';
import type { ThreeMfSummary } from '#lib/domain/threemf.ts';
import { EntryTooLargeError, entryChunks, readZipDirectory, type ZipFileEntry } from './zipfile';

export { GCODE_ENTRY_MAX_BYTES, GCODE_TOTAL_MAX_BYTES, stripCopyTail };

/**
 * The measurements a browser wrote into a slimmed 3MF (`Metadata/tmt_gcode_stats.json`), or null when
 * absent, too large or not valid. Untrusted input: see `parseGcodeStats`. Never throws.
 */
async function readStatsEntry(
	path: string,
	byName: Map<string, ZipFileEntry>
): Promise<GcodeStatsPlates | null> {
	const entry = byName.get(GCODE_STATS_ENTRY);
	if (!entry || entry.usize > GCODE_STATS_MAX_BYTES) return null;
	try {
		const parts: Uint8Array[] = [];
		let size = 0;
		for await (const c of entryChunks(path, entry, GCODE_STATS_MAX_BYTES)) {
			size += c.length;
			parts.push(c);
		}
		const buf = new Uint8Array(size);
		let o = 0;
		for (const c of parts) {
			buf.set(c, o);
			o += c.length;
		}
		return parseGcodeStats(buf);
	} catch {
		return null;
	}
}

export interface GcodeStatsReport {
	/** Plates that got exact data. */
	plates: number;
	/** Plates in the file that have a G-code entry. */
	withGcode: number;
	/** Plates whose exact data came from a browser's measurements entry (no G-code in the file). */
	fromEntry: number;
	ms: number;
	/** Why the work stopped early (budget), or null. */
	note: string | null;
}

/** Default budget for all plates of one file, ms (override with `TMT_GCODE_BUDGET_MS`). */
export const gcodeBudgetMs = () => {
	const v = Number(process.env.TMT_GCODE_BUDGET_MS);
	return Number.isFinite(v) && v > 0 ? v : 240_000;
};

/**
 * Adds `exact` to each plate of `summary` whose G-code names its objects. Never throws: a file
 * without G-code, without object markers or with unreadable entries is simply left as it is.
 */
export async function attachGcodeObjectStats(
	path: string,
	summary: ThreeMfSummary,
	budgetMs = gcodeBudgetMs(),
	caps = { entry: GCODE_ENTRY_MAX_BYTES, total: GCODE_TOTAL_MAX_BYTES },
	/** The clock, in ms; injectable so tests need not race the wall clock. */
	now: () => number = () => performance.now()
): Promise<GcodeStatsReport> {
	const t0 = now();
	const rep: GcodeStatsReport = { plates: 0, withGcode: 0, fromEntry: 0, ms: 0, note: null };
	let dir;
	try {
		dir = await readZipDirectory(path);
	} catch {
		return rep;
	}
	let total = 0;
	const timeNote = () =>
		`Per-object measuring stopped after ${Math.round(budgetMs / 1000)} s; the remaining plates are shared by volume.`;
	const byName = new Map(dir.map((e) => [e.name, e]));
	let stats: GcodeStatsPlates | null = null;
	for (const pl of summary.plates) {
		const entry = byName.get(`Metadata/plate_${pl.index}.gcode`);
		if (!entry) {
			// A file slimmed in the browser has no G-code, only the measurements; the G-code of a plate wins.
			stats ??= (await readStatsEntry(path, byName)) ?? new Map();
			const fromBrowser = stats.get(pl.index);
			if (fromBrowser) {
				pl.exact = fromBrowser;
				rep.plates++;
				rep.fromEntry++;
			}
			continue;
		}
		rep.withGcode++;
		if (now() - t0 > budgetMs) {
			rep.note = timeNote();
			break;
		}
		try {
			const scan = new GcodeObjectScanner();
			let timedOut = false;
			let overTotal = false;
			for await (const chunk of entryChunks(path, entry, caps.entry)) {
				total += chunk.length;
				if (total > caps.total) {
					overTotal = true;
					break;
				}
				if (now() - t0 > budgetMs) {
					timedOut = true;
					break;
				}
				scan.push(chunk);
			}
			if (timedOut || overTotal) {
				rep.note = timedOut
					? timeNote()
					: 'The G-code is too large to measure per object; the remaining plates are shared by volume.';
				break;
			}
			const exact = exactFromScan(scan.finish());
			if (exact) {
				pl.exact = exact;
				rep.plates++;
			}
		} catch (e) {
			if (e instanceof EntryTooLargeError)
				rep.note ??= `The G-code of plate ${pl.index} is too large to measure per object; it is shared by volume.`;
			/* unreadable entry: this plate keeps the volume split */
		}
	}
	rep.ms = Math.round(now() - t0);
	return rep;
}
