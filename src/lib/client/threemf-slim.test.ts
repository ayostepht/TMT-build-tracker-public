import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, strToU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GCODE_STATS_ENTRY, encodeGcodeStats } from '#lib/domain/gcode-exact.ts';
import { attachGcodeObjectStats } from '#lib/server/threemf/gcode-stats.ts';
import { syntheticGcode } from '#lib/server/threemf/gcode-fixtures.ts';
import { makeProjectThreeMf } from '#lib/server/threemf/fixtures.ts';
import { parseThreeMfFile } from '#lib/server/threemf/index.ts';
import { slimThreeMf, SlimError } from './threemf-slim-core.ts';
import {
	cannotSlimMessage,
	prepareThreeMfBody,
	setThreeMfLimit,
	tooLargeMessage
} from './threemf-slim.ts';
import { GEOMETRY_IMPORT_ANSWER_MS, sendRaw, UPLOAD_ANSWER_MS } from './api.ts';

// ---- a zip writer with the shapes real slicers write: stored, deflated and data-descriptor entries
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc32 = (d: Uint8Array) => {
	let c = 0xffffffff;
	for (const b of d) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
interface E {
	name: string;
	data: Uint8Array;
	method: 0 | 8;
	descriptor?: boolean;
	/** An extra field in the local header only, as some writers do. */
	localExtra?: number;
}
function writeZip(entries: E[]): Uint8Array {
	const out: Uint8Array[] = [];
	const cd: Uint8Array[] = [];
	let pos = 0;
	const push = (b: Uint8Array) => {
		out.push(b);
		pos += b.length;
	};
	for (const e of entries) {
		const body = e.method === 8 ? deflateSync(e.data) : e.data;
		const name = strToU8(e.name);
		const crc = crc32(e.data);
		const flags = (e.descriptor ? 8 : 0) | 0x800;
		const extra = new Uint8Array(e.localExtra ?? 0);
		const h = new Uint8Array(30 + name.length + extra.length);
		const v = new DataView(h.buffer);
		v.setUint32(0, 0x04034b50, true);
		v.setUint16(4, 20, true);
		v.setUint16(6, flags, true);
		v.setUint16(8, e.method, true);
		v.setUint16(10, 0x6000, true);
		v.setUint16(12, 0x5821, true);
		if (!e.descriptor) {
			v.setUint32(14, crc, true);
			v.setUint32(18, body.length, true);
			v.setUint32(22, e.data.length, true);
		}
		v.setUint16(26, name.length, true);
		v.setUint16(28, extra.length, true);
		h.set(name, 30);
		const offset = pos;
		push(h);
		push(body);
		if (e.descriptor) {
			const d = new Uint8Array(16);
			const dv = new DataView(d.buffer);
			dv.setUint32(0, 0x08074b50, true);
			dv.setUint32(4, crc, true);
			dv.setUint32(8, body.length, true);
			dv.setUint32(12, e.data.length, true);
			push(d);
		}
		const c = new Uint8Array(46 + name.length);
		const cv = new DataView(c.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 45, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, flags, true);
		cv.setUint16(10, e.method, true);
		cv.setUint16(12, 0x6000, true);
		cv.setUint16(14, 0x5821, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, body.length, true);
		cv.setUint32(24, e.data.length, true);
		cv.setUint16(28, name.length, true);
		cv.setUint32(42, offset, true);
		c.set(name, 46);
		cd.push(c);
	}
	const cdStart = pos;
	for (const c of cd) push(c);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, pos - cdStart, true);
	ev.setUint32(16, cdStart, true);
	push(end);
	const all = new Uint8Array(pos);
	let o = 0;
	for (const b of out) {
		all.set(b, o);
		o += b.length;
	}
	return all;
}

const blobOf = (parts: Uint8Array[]) => new Blob(parts as BlobPart[]);

const dir = mkdtempSync(join(tmpdir(), 'tmt-slim-'));
const toFile = (name: string, bytes: Uint8Array) => {
	const p = join(dir, name);
	writeFileSync(p, bytes);
	return p;
};

/** A sliced project with G-code for three plates: deflated, stored and deflated with a data descriptor. */
function slicedProject(opts: { stats?: Uint8Array } = {}) {
	const project = makeProjectThreeMf({
		sliced: true,
		app: 'ElegooSlicer-1.0.0',
		filamentTypes: ['PETG', 'TPU'],
		plates: [
			{
				name: 'A',
				prediction: 3600,
				weight: 20,
				filaments: { 1: 20 },
				objects: [{ name: 'Wheel' }, { name: 'Axle' }]
			},
			{
				name: 'B',
				prediction: 1800,
				weight: 9,
				filaments: { 1: 5, 2: 4 },
				objects: [{ name: 'Handle', instances: 2 }]
			},
			{ name: 'C', prediction: 600, weight: 3, filaments: { 1: 3 }, objects: [{ name: 'Clip' }] }
		]
	});
	const files = unzipSync(project);
	const entries: E[] = Object.entries(files).map(([name, data]) => ({
		name,
		data,
		method: name.endsWith('.png') ? 0 : 8,
		descriptor: name === 'Metadata/slice_info.config',
		localExtra: name === '3D/3dmodel.model' ? 12 : 0
	}));
	const g = (objects: string[], tools?: number[]) =>
		strToU8(syntheticGcode({ objects, tools, layers: 12, moves: 8 }));
	entries.push(
		{ name: 'Metadata/plate_1.gcode', data: g(['Wheel', 'Axle'], [0, 1]), method: 8 },
		{ name: 'Metadata/plate_2.gcode', data: g(['Handle']), method: 0 },
		{ name: 'Metadata/plate_3.gcode', data: g(['Clip']), method: 8, descriptor: true },
		{ name: 'Metadata/plate_1.gcode.md5', data: strToU8('abc'), method: 0 }
	);
	if (opts.stats) entries.push({ name: GCODE_STATS_ENTRY, data: opts.stats, method: 0 });
	return writeZip(entries);
}

describe('slimThreeMf', () => {
	it('gives the server the same summary and exact data as the full file, minus the G-code', async () => {
		const full = slicedProject();
		const fullPath = toFile('full.3mf', full);
		const slim = await slimThreeMf(blobOf([full]));
		expect(slim.measuredPlates).toBe(3);
		expect(slim.gcodePlates).toBe(3);
		const slimBytes = new Uint8Array(await slim.blob.arrayBuffer());
		expect(slimBytes.length).toBeLessThan(full.length);
		const slimPath = toFile('slim.3mf', slimBytes);

		const names = Object.keys(unzipSync(slimBytes));
		expect(names).toContain(GCODE_STATS_ENTRY);
		expect(names).toContain('Metadata/plate_1.gcode.md5');
		expect(names).toContain('3D/3dmodel.model');
		expect(names.filter((n) => /plate_\d\.gcode$/.test(n) || n.startsWith('3D/Objects/'))).toEqual(
			[]
		);

		const a = await parseThreeMfFile(fullPath);
		await attachGcodeObjectStats(fullPath, a);
		const b = await parseThreeMfFile(slimPath);
		const rep = await attachGcodeObjectStats(slimPath, b);
		expect(rep.fromEntry).toBe(3);
		expect(a.plates.every((p) => (p.exact?.length ?? 0) > 0)).toBe(true);
		expect(b).toEqual(a); // summary, thumbnails and exact data identical
	});

	it('copies kept entries byte for byte (data descriptors resolved)', async () => {
		const full = slicedProject();
		const slim = await slimThreeMf(blobOf([full]), { measure: false });
		expect(slim.measuredPlates).toBe(0);
		const a = unzipSync(full);
		const b = unzipSync(new Uint8Array(await slim.blob.arrayBuffer()));
		expect(Object.keys(b)).not.toContain(GCODE_STATS_ENTRY);
		for (const [name, data] of Object.entries(b)) expect(data).toEqual(a[name]);
	});

	it('a file that holds both G-code and the entry: the G-code wins on the server', async () => {
		const lie = encodeGcodeStats(
			new Map([[1, [{ name: 'Wheel', seconds: 99999, mm: { '1': 1 } }]]])
		);
		const p = toFile('both.3mf', slicedProject({ stats: lie }));
		const s = await parseThreeMfFile(p);
		const rep = await attachGcodeObjectStats(p, s);
		expect(rep.fromEntry).toBe(0);
		expect(s.plates[0].exact!.find((o) => o.name === 'Wheel')!.seconds).toBeLessThan(99999);
	});

	it('server ignores a bad or oversized entry in a file without G-code', async () => {
		const base = unzipSync(
			makeProjectThreeMf({
				sliced: true,
				plates: [{ objects: [{ name: 'Wheel' }], prediction: 60, weight: 1, filaments: { 1: 1 } }]
			})
		);
		const mk = (data: Uint8Array) =>
			toFile(
				`bad-${Math.random()}.3mf`,
				writeZip([
					...Object.entries(base).map(([name, d]) => ({ name, data: d, method: 8 as const })),
					{ name: GCODE_STATS_ENTRY, data, method: 8 }
				])
			);
		for (const data of [
			strToU8('{not json'),
			strToU8(JSON.stringify({ v: 9, plates: [] })),
			new Uint8Array(2 * 1024 * 1024).fill(32)
		]) {
			const p = mk(data);
			const s = await parseThreeMfFile(p);
			const rep = await attachGcodeObjectStats(p, s);
			expect(rep.plates).toBe(0);
			expect(s.plates[0].exact).toBeUndefined();
		}
	});

	it('survives a corrupt G-code entry: that plate keeps the volume split', async () => {
		const full = slicedProject();
		const bad = new Uint8Array(full);
		// damage the deflate stream of plate 1 (find its local header)
		const needle = strToU8('Metadata/plate_1.gcode');
		for (let i = 0; i < bad.length - 40; i++) {
			if (bad[i] === 0x50 && bad[i + 1] === 0x4b && bad[i + 2] === 3 && bad[i + 3] === 4) {
				const nl = bad[i + 26] | (bad[i + 27] << 8);
				const name = new TextDecoder().decode(bad.subarray(i + 30, i + 30 + nl));
				if (name === new TextDecoder().decode(needle)) {
					for (let k = 0; k < 40; k++) bad[i + 30 + nl + 2 + k] ^= 0xa5;
					break;
				}
			}
		}
		const r = await slimThreeMf(blobOf([bad]));
		expect(r.measuredPlates).toBe(2);
	});

	it('reports progress and respects per-entry caps', async () => {
		const full = slicedProject();
		const seen: number[] = [];
		await slimThreeMf(blobOf([full]), { onProgress: (f) => seen.push(f) });
		expect(seen.at(-1)).toBe(1);
		expect(seen.every((f, i) => i === 0 || f >= seen[i - 1])).toBe(true);
		const r = await slimThreeMf(blobOf([full]), { caps: { entry: 100, total: 1e9 } });
		expect(r.measuredPlates).toBe(0);
		expect(r.notes.join(' ')).toMatch(/too large/);
	});

	it('refuses what it cannot read with a SlimError', async () => {
		await expect(slimThreeMf(blobOf([new Uint8Array(100)]))).rejects.toBeInstanceOf(SlimError);
		await expect(slimThreeMf(blobOf([strToU8('x'.repeat(5000))]))).rejects.toThrow(/zip/);
		const z = new Uint8Array(slicedProject());
		// mark the end record as zip64
		for (let i = z.length - 22; i >= 0; i--)
			if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 5 && z[i + 3] === 6) {
				z[i + 16] = z[i + 17] = z[i + 18] = z[i + 19] = 0xff;
				break;
			}
		await expect(slimThreeMf(blobOf([z]))).rejects.toThrow(/zip64/);
	});
});

describe('the limit pre-check', () => {
	const file = (size: number, name = 'big.gcode.3mf') => new File([new Uint8Array(size)], name);
	const MB = 1024 * 1024;
	// Node has no Worker; the slimmer itself is the test seam, so pretend the browser has one.
	beforeEach(() => vi.stubGlobal('Worker', class {}));
	afterEach(() => vi.unstubAllGlobals());

	it('says so when the browser has no way to run the reader', async () => {
		vi.stubGlobal('Worker', undefined);
		setThreeMfLimit(2 * MB);
		await expect(prepareThreeMfBody(file(3 * MB), {}, vi.fn())).rejects.toThrow(
			/over the 2 MB this site accepts/
		);
		setThreeMfLimit(null);
	});

	it('sends the file itself when the limit is unknown or it fits', async () => {
		const run = vi.fn();
		setThreeMfLimit(null);
		const f = file(5 * MB);
		expect(await prepareThreeMfBody(f, {}, run)).toBe(f);
		setThreeMfLimit(5 * MB);
		expect(await prepareThreeMfBody(f, {}, run)).toBe(f);
		expect(run).not.toHaveBeenCalled();
	});

	it('uses the slim blob when the file is over the limit', async () => {
		setThreeMfLimit(2 * MB);
		const slim = blobOf([new Uint8Array(MB)]);
		const run = vi.fn(async () => ({ blob: slim, measuredPlates: 3, gcodePlates: 3, notes: [] }));
		const body = await prepareThreeMfBody(file(3 * MB), { measure: true }, run);
		expect(body).toBe(slim);
		expect(run).toHaveBeenCalledWith(expect.anything(), true, undefined);
	});

	it('names the limit and the way out when the slim file is still too large or the reader fails', async () => {
		setThreeMfLimit(2 * MB);
		const big = blobOf([new Uint8Array(3 * MB)]);
		await expect(
			prepareThreeMfBody(file(9 * MB), {}, async () => ({
				blob: big,
				measuredPlates: 0,
				gcodePlates: 0,
				notes: []
			}))
		).rejects.toThrow(tooLargeMessage('big.gcode.3mf', 9 * MB, 2 * MB));
		await expect(
			prepareThreeMfBody(file(9 * MB), {}, async () => {
				throw new SlimError('it is a zip64 file');
			})
		).rejects.toThrow(cannotSlimMessage('big.gcode.3mf', 9 * MB, 2 * MB, 'it is a zip64 file'));
		const m = tooLargeMessage('big.gcode.3mf', 9 * MB, 2 * MB);
		expect(m).toMatch(/9 MB/);
		expect(m).toMatch(/2 MB/);
		expect(m).toMatch(/without G-code/);
		setThreeMfLimit(null);
	});
});

const failure = (p: Promise<unknown>) =>
	p.then(
		() => new Error('resolved'),
		(e: Error) => e
	);

describe('sendRaw never hangs silently', () => {
	class FakeXhr {
		static last: FakeXhr;
		upload: { onprogress?: (e: unknown) => void; onload?: () => void } = {};
		onload?: () => void;
		onerror?: () => void;
		onabort?: () => void;
		ontimeout?: () => void;
		status = 0;
		responseText = '';
		aborted = false;
		open() {}
		setRequestHeader() {}
		send() {
			FakeXhr.last = this;
		}
		abort() {
			this.aborted = true;
			this.onabort?.();
		}
	}
	const opts = {
		url: '/x',
		body: blobOf([strToU8('x')]),
		contentType: 'application/octet-stream',
		tooLarge: 'too large'
	};

	it('rejects with a sentence when no progress arrives', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('XMLHttpRequest', FakeXhr);
		try {
			const caught = failure(sendRaw({ ...opts, stallMs: 1000 }));
			FakeXhr.last.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 100 });
			await vi.advanceTimersByTimeAsync(900);
			FakeXhr.last.upload.onprogress!({ lengthComputable: true, loaded: 2, total: 100 }); // resets the timer
			await vi.advanceTimersByTimeAsync(900);
			expect(FakeXhr.last.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(200);
			expect((await caught).message).toMatch(/stopped moving/);
			expect(FakeXhr.last.aborted).toBe(true);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it('waits for the server after the last byte, then gives up with a sentence', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('XMLHttpRequest', FakeXhr);
		try {
			const caught = failure(sendRaw({ ...opts, stallMs: 1000, answerMs: 5000 }));
			FakeXhr.last.upload.onload!();
			await vi.advanceTimersByTimeAsync(4000);
			expect(FakeXhr.last.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1500);
			expect((await caught).message).toMatch(/too long to answer/);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it('takes the answer time and message per call', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('XMLHttpRequest', FakeXhr);
		try {
			const caught = failure(
				sendRaw({ ...opts, answerMs: 20_000, answerMessage: 'The import may still be finishing.' })
			);
			FakeXhr.last.upload.onload!();
			await vi.advanceTimersByTimeAsync(19_000);
			expect(FakeXhr.last.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1500);
			expect((await caught).message).toBe('The import may still be finishing.');
			expect(GEOMETRY_IMPORT_ANSWER_MS).toBeGreaterThan(UPLOAD_ANSWER_MS);
			expect(GEOMETRY_IMPORT_ANSWER_MS).toBe(30 * 60_000);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});

	it('maps abort, timeout, 413 and a good answer', async () => {
		vi.stubGlobal('XMLHttpRequest', FakeXhr);
		try {
			let p = failure(sendRaw(opts));
			FakeXhr.last.ontimeout!();
			expect(((await p) as Error).message).toMatch(/timed out/);
			p = failure(sendRaw(opts));
			FakeXhr.last.onabort!();
			expect(((await p) as Error).message).toMatch(/cancelled/);
			p = failure(sendRaw(opts));
			FakeXhr.last.status = 413;
			FakeXhr.last.onload!();
			expect(((await p) as Error).message).toBe('too large');
			const ok = sendRaw<{ a: number }>(opts);
			FakeXhr.last.status = 200;
			FakeXhr.last.responseText = '{"a":1}';
			FakeXhr.last.onload!();
			expect(await ok).toEqual({ a: 1 });
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
