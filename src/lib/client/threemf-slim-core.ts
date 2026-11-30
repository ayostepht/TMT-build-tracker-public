/**
 * Shrinks a sliced 3MF in the browser so it can be uploaded, and measures its G-code on the way.
 *
 * A project sliced with G-code for every plate is mostly `Metadata/plate_N.gcode` (hundreds of MB
 * unpacked) which the server only ever stream-scans for per-object time and filament. This module
 * does that scan on the device (`GcodeObjectScanner`, the same code and the same
 * `exactFromScan` rounding as the server), then builds a new zip from slices of the original file:
 * every entry except the G-code and `3D/Objects/*` (the parser never reads them) is copied byte for
 * byte, and one small stored entry `Metadata/tmt_gcode_stats.json` carries the measurements.
 *
 * Memory stays flat: the file is read with `Blob.slice` (central directory, small entries, and the
 * G-code as a stream through `DecompressionStream`); the result is a `Blob` that references slices of
 * the original, not copies.
 *
 * Runs in a Web Worker (`threemf-slim.worker.ts`); kept free of worker and DOM globals except
 * `Blob`, `DecompressionStream` and `TextEncoder`, so unit tests run it directly.
 */
import { GcodeObjectScanner } from '#lib/domain/gcode-objects.ts';
import {
	GCODE_ENTRY_MAX_BYTES,
	GCODE_STATS_ENTRY,
	GCODE_STATS_MAX_BYTES,
	GCODE_TOTAL_MAX_BYTES,
	encodeGcodeStats,
	exactFromScan,
	type GcodeStatsPlates
} from '#lib/domain/gcode-exact.ts';

/** The file cannot be slimmed here; `message` says why in plain words (shown after the main sentence). */
export class SlimError extends Error {}

export interface SlimResult {
	blob: Blob;
	/** Plates whose G-code gave per-object numbers. */
	measuredPlates: number;
	/** G-code entries found in the file. */
	gcodePlates: number;
	/** Notes for the maker (a plate too large to measure), may be empty. */
	notes: string[];
}

export interface SlimOptions {
	/** Scan the G-code (default). Off for callers that only need the plate totals. */
	measure?: boolean;
	/** 0..1 while the G-code is read. */
	onProgress?: (fraction: number) => void;
	/** Test seams: smaller caps. */
	caps?: { entry: number; total: number };
}

interface Entry {
	name: string;
	nameBytes: Uint8Array;
	/** The 46 fixed bytes of its central directory record. */
	cd: Uint8Array;
	flags: number;
	method: number;
	crc: number;
	csize: number;
	usize: number;
	offset: number;
}

const GCODE_RE = /^Metadata\/plate_(\d+)\.gcode$/;
const LOCAL_SIG = 0x04034b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const MAX_CD_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 5000;

/** Entries a slimmed file leaves out: the G-code (measured instead) and the meshes. */
export const isDroppedEntry = (name: string) =>
	GCODE_RE.test(name) || name.startsWith('3D/Objects/');

const bytesOf = async (blob: Blob, start: number, end: number) =>
	new Uint8Array(await blob.slice(start, end).arrayBuffer());

async function readDirectory(blob: Blob): Promise<Entry[]> {
	if (blob.size < 22) throw new SlimError('it is not a zip file');
	const tailLen = Math.min(blob.size, 65557);
	const tail = await bytesOf(blob, blob.size - tailLen, blob.size);
	const tv = new DataView(tail.buffer);
	let eocd = -1;
	for (let i = tail.length - 22; i >= 0; i--)
		if (tv.getUint32(i, true) === EOCD_SIG) {
			eocd = i;
			break;
		}
	if (eocd < 0) throw new SlimError('its zip directory is missing or damaged');
	const count = tv.getUint16(eocd + 10, true);
	const cdSize = tv.getUint32(eocd + 12, true);
	const cdOffset = tv.getUint32(eocd + 16, true);
	if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
		throw new SlimError('it is a zip64 file, which this browser reader does not support');
	if (cdOffset + cdSize > blob.size || cdSize > MAX_CD_BYTES || count > MAX_ENTRIES)
		throw new SlimError('its zip directory is damaged or too large');
	const cd = await bytesOf(blob, cdOffset, cdOffset + cdSize);
	const v = new DataView(cd.buffer);
	const out: Entry[] = [];
	let o = 0;
	for (let n = 0; n < count; n++) {
		if (o + 46 > cd.length || v.getUint32(o, true) !== CD_SIG)
			throw new SlimError('its zip directory is damaged');
		const flags = v.getUint16(o + 8, true);
		const nlen = v.getUint16(o + 28, true);
		const elen = v.getUint16(o + 30, true);
		const clen = v.getUint16(o + 32, true);
		if (o + 46 + nlen + elen + clen > cd.length)
			throw new SlimError('its zip directory is damaged');
		const nameBytes = cd.slice(o + 46, o + 46 + nlen);
		if (
			v.getUint32(o + 20, true) === 0xffffffff ||
			v.getUint32(o + 24, true) === 0xffffffff ||
			v.getUint32(o + 42, true) === 0xffffffff
		)
			throw new SlimError('it is a zip64 file, which this browser reader does not support');
		out.push({
			name: new TextDecoder(flags & 0x800 ? 'utf-8' : 'latin1').decode(nameBytes),
			nameBytes,
			cd: cd.slice(o, o + 46),
			flags,
			method: v.getUint16(o + 10, true),
			crc: v.getUint32(o + 16, true),
			csize: v.getUint32(o + 20, true),
			usize: v.getUint32(o + 24, true),
			offset: v.getUint32(o + 42, true)
		});
		o += 46 + nlen + elen + clen;
	}
	return out;
}

/** Where an entry's data starts: after its local header (whose name and extra lengths may differ from the directory's). */
async function dataStart(blob: Blob, e: Entry): Promise<number> {
	if (e.offset + 30 > blob.size) throw new SlimError('an entry points outside the file');
	const h = new DataView((await bytesOf(blob, e.offset, e.offset + 30)).buffer);
	if (h.getUint32(0, true) !== LOCAL_SIG) throw new SlimError('an entry header is damaged');
	const start = e.offset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
	if (start + e.csize > blob.size) throw new SlimError('an entry points outside the file');
	return start;
}

/** Inflated chunks of one entry. Stops (and releases the stream) when the consumer breaks out. */
async function* inflated(blob: Blob, e: Entry, start: number): AsyncGenerator<Uint8Array> {
	if (e.csize === 0) return;
	if (e.flags & 1) throw new Error('encrypted entry');
	if (e.method !== 0 && e.method !== 8) throw new Error('unsupported compression');
	let stream: ReadableStream<Uint8Array> = blob.slice(start, start + e.csize).stream();
	if (e.method === 8)
		stream = stream.pipeThrough(
			new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<
				Uint8Array,
				Uint8Array
			>
		);
	const reader = stream.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			yield value;
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

/** Whether this browser can inflate raw deflate streams (needed for compressed G-code). */
export function canInflate(): boolean {
	try {
		new DecompressionStream('deflate-raw');
		return true;
	} catch {
		return false;
	}
}

function crc32(data: Uint8Array): number {
	let c: number;
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) {
		c = (crc ^ data[i]) & 0xff;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		crc = (crc >>> 8) ^ c;
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** A local file header with the sizes filled in (no data descriptor, no extra field). */
function localHeader(
	nameBytes: Uint8Array,
	f: {
		version: number;
		flags: number;
		method: number;
		time: number;
		date: number;
		crc: number;
		csize: number;
		usize: number;
	}
): Uint8Array {
	const h = new Uint8Array(30 + nameBytes.length);
	const v = new DataView(h.buffer);
	v.setUint32(0, LOCAL_SIG, true);
	v.setUint16(4, f.version, true);
	v.setUint16(6, f.flags & ~8, true);
	v.setUint16(8, f.method, true);
	v.setUint16(10, f.time, true);
	v.setUint16(12, f.date, true);
	v.setUint32(14, f.crc, true);
	v.setUint32(18, f.csize, true);
	v.setUint32(22, f.usize, true);
	v.setUint16(26, nameBytes.length, true);
	v.setUint16(28, 0, true);
	h.set(nameBytes, 30);
	return h;
}

/**
 * Builds the slim file from `blob` (a zip) and, unless `measure` is off, measures each plate's
 * G-code. Throws `SlimError` when the file cannot be handled here (the caller says so to the maker).
 */
export async function slimThreeMf(blob: Blob, opts: SlimOptions = {}): Promise<SlimResult> {
	const measure = opts.measure !== false;
	const caps = opts.caps ?? { entry: GCODE_ENTRY_MAX_BYTES, total: GCODE_TOTAL_MAX_BYTES };
	let dir: Entry[];
	try {
		dir = await readDirectory(blob);
	} catch (e) {
		if (e instanceof SlimError) throw e;
		throw new SlimError('it could not be read as a zip file');
	}
	const gcode = dir.filter((e) => GCODE_RE.test(e.name));
	const stats: GcodeStatsPlates = new Map();
	const notes: string[] = [];
	if (measure && gcode.length) {
		if (gcode.some((e) => e.method === 8) && !canInflate())
			throw new SlimError('this browser cannot unpack compressed files (DecompressionStream)');
		const workTotal = gcode.reduce((a, e) => a + e.usize, 0) || 1;
		let work = 0;
		let total = 0;
		let stop = false;
		const report = () => opts.onProgress?.(Math.min(1, work / workTotal));
		report();
		for (const e of gcode) {
			if (stop) break;
			const index = Number(GCODE_RE.exec(e.name)![1]);
			try {
				const start = await dataStart(blob, e);
				const scan = new GcodeObjectScanner();
				let seen = 0;
				let tooBig = false;
				for await (const chunk of inflated(blob, e, start)) {
					seen += chunk.length;
					total += chunk.length;
					if (seen > caps.entry) {
						tooBig = true;
						notes.push(`The G-code of plate ${index} is too large to measure per object.`);
						break;
					}
					if (total > caps.total) {
						tooBig = true;
						stop = true;
						notes.push(
							'The G-code is too large to measure per object; the other plates are skipped.'
						);
						break;
					}
					scan.push(chunk);
					work += chunk.length;
					report();
				}
				if (tooBig) continue;
				const exact = exactFromScan(scan.finish());
				if (exact) stats.set(index, exact);
			} catch (err) {
				if (err instanceof SlimError) throw err;
				/* an unreadable plate keeps the volume split, as on the server */
			}
		}
	}

	// The new zip: kept entries rewritten with a plain local header, then the measurements.
	const parts: BlobPart[] = [];
	const cdRecords: Uint8Array[] = [];
	let pos = 0;
	const add = (part: Uint8Array | Blob, size: number) => {
		parts.push(part as BlobPart);
		pos += size;
	};
	const kept = dir.filter((e) => !isDroppedEntry(e.name) && e.name !== GCODE_STATS_ENTRY);
	for (const e of kept) {
		const start = await dataStart(blob, e);
		const head = new DataView(e.cd.buffer, e.cd.byteOffset, e.cd.byteLength);
		const hdr = localHeader(e.nameBytes, {
			version: head.getUint16(6, true),
			flags: e.flags,
			method: e.method,
			time: head.getUint16(12, true),
			date: head.getUint16(14, true),
			crc: e.crc,
			csize: e.csize,
			usize: e.usize
		});
		const rec = e.cd.slice();
		const rv = new DataView(rec.buffer);
		rv.setUint16(8, e.flags & ~8, true);
		rv.setUint16(30, 0, true); // extra
		rv.setUint16(32, 0, true); // comment
		rv.setUint16(34, 0, true); // disk
		rv.setUint32(42, pos, true);
		cdRecords.push(rec, e.nameBytes);
		add(hdr, hdr.length);
		add(blob.slice(start, start + e.csize), e.csize);
	}
	let count = kept.length;
	if (stats.size) {
		const body = encodeGcodeStats(stats);
		if (body.length > GCODE_STATS_MAX_BYTES)
			throw new SlimError('the measurements are too large to send');
		const nameBytes = new TextEncoder().encode(GCODE_STATS_ENTRY);
		const hdr = localHeader(nameBytes, {
			version: 20,
			flags: 0x800,
			method: 0,
			time: 0,
			date: 0x21, // 1980-01-01
			crc: crc32(body),
			csize: body.length,
			usize: body.length
		});
		const rec = new Uint8Array(46);
		const rv = new DataView(rec.buffer);
		rv.setUint32(0, CD_SIG, true);
		rv.setUint16(4, 20, true);
		rv.setUint16(6, 20, true);
		rv.setUint16(8, 0x800, true);
		rv.setUint16(10, 0, true);
		rv.setUint16(12, 0, true);
		rv.setUint16(14, 0x21, true);
		rv.setUint32(16, crc32(body), true);
		rv.setUint32(20, body.length, true);
		rv.setUint32(24, body.length, true);
		rv.setUint16(28, nameBytes.length, true);
		rv.setUint32(42, pos, true);
		cdRecords.push(rec, nameBytes);
		add(hdr, hdr.length);
		add(body, body.length);
		count++;
	}
	const cdStart = pos;
	let cdSize = 0;
	for (const r of cdRecords) {
		parts.push(r as BlobPart);
		cdSize += r.length;
	}
	if (count > 0xfffe || cdStart + cdSize >= 0xffffffff)
		throw new SlimError('the slimmed file would need zip64');
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, EOCD_SIG, true);
	ev.setUint16(8, count, true);
	ev.setUint16(10, count, true);
	ev.setUint32(12, cdSize, true);
	ev.setUint32(16, cdStart, true);
	parts.push(eocd as BlobPart);
	opts.onProgress?.(1);
	return {
		blob: new Blob(parts, { type: 'application/octet-stream' }),
		measuredPlates: stats.size,
		gcodePlates: gcode.length,
		notes
	};
}
