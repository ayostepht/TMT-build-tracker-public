/**
 * Klipper (Moonraker) through a link: the slicer's time estimate and layer count from the file's
 * metadata (`/server/files/metadata`), and the limits on asking. Mock sockets and a local web
 * server only: nothing here contacts a printer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { adapters } from './adapters';
import {
	MAX_LAYER_COUNT,
	META_MAX_ASKS,
	META_MIN_INTERVAL_MS,
	MetaQueue,
	normalizeMoonraker,
	parseFileMeta,
	remainingSeconds
} from './adapters/moonraker';
import { linkConfig, linkMock, MOCK_HOST } from './moonraker-link-mock';
import { setResolver } from './outbound';
import { resetFakeSocket } from './ws-test';
import type { AdapterHandle } from './types';

const cleanup: (() => unknown)[] = [];
beforeEach(() => setResolver(async () => ['93.184.216.34']));
afterEach(async () => {
	vi.useRealTimers();
	setResolver(null);
	resetFakeSocket();
	vi.restoreAllMocks();
	while (cleanup.length) await cleanup.pop()!();
});
function collect(h: AdapterHandle) {
	const seen: PrinterStatus[] = [];
	h.status$((s) => seen.push(s));
	cleanup.push(() => h.close());
	return seen;
}
async function until<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
	const t0 = Date.now();
	for (;;) {
		const v = fn();
		if (v) return v;
		if (Date.now() - t0 > ms) throw new Error('timeout');
		await new Promise((r) => setTimeout(r, 25));
	}
}
const PRINTING = {
	print_stats: {
		state: 'printing',
		filename: 'sample_part_plate1.gcode',
		print_duration: 1000,
		info: { total_layer: null, current_layer: null }
	},
	virtual_sdcard: { progress: 0.3697 },
	extruder: { temperature: 210, target: 210 },
	heater_bed: { temperature: 60, target: 60 }
};
const META = { result: { estimated_time: 7200, layer_count: 120, layer_height: 0.2 } };

describe('file metadata', () => {
	it('keeps only sane numbers', () => {
		expect(parseFileMeta({ result: { estimated_time: 3600.4, layer_count: 120 } })).toEqual({
			estimatedSec: 3600,
			layerCount: 120
		});
		const bad = [
			{ estimated_time: -5, layer_count: 0 },
			{ estimated_time: 1e12, layer_count: 1e9 },
			{ estimated_time: '3600', layer_count: '12' },
			{ estimated_time: NaN, layer_count: 12.5 },
			{ estimated_time: null, layer_count: MAX_LAYER_COUNT + 1 },
			{ estimated_time: 0 }
		];
		for (const r of bad) expect(parseFileMeta({ result: r })).toBeNull();
		for (const j of [null, 5, 'x', [], { result: 'x' }, { error: { code: 404 } }])
			expect(parseFileMeta(j)).toBeNull();
		// one good field is kept, the bad one dropped
		expect(parseFileMeta({ result: { estimated_time: 1e12, layer_count: 40 } })).toEqual({
			layerCount: 40
		});
	});

	it('time left is estimate x (1 - progress), never negative, never above the estimate', () => {
		const m = { estimatedSec: 1000 };
		expect(remainingSeconds(m, 0, 0)).toBe(1000);
		expect(remainingSeconds(m, 0.5, 400)).toBe(500);
		expect(remainingSeconds(m, 1, 1200)).toBe(0);
		expect(remainingSeconds(m, 1.4, 1)).toBe(0);
		expect(remainingSeconds(m, undefined, 300)).toBe(700);
		expect(remainingSeconds(m, undefined, 5000)).toBe(0);
		expect(remainingSeconds(m, undefined, undefined)).toBeUndefined();
		// no estimate: the old extrapolation
		expect(remainingSeconds(undefined, 0.5, 600)).toBe(600);
		expect(remainingSeconds(undefined, 0, 600)).toBeUndefined();
	});

	it('normalizeMoonraker uses it, and a printer total wins over the file total', () => {
		const st = { ...PRINTING };
		const s = normalizeMoonraker(st, { estimatedSec: 7200, layerCount: 120 });
		expect(s).toMatchObject({ totalLayers: 120, remainingSec: Math.round(7200 * (1 - 0.3697)) });
		expect(s.layer).toBeUndefined();
		expect(
			normalizeMoonraker(
				{ print_stats: { state: 'printing', info: { total_layer: 50, current_layer: 3 } } },
				{ layerCount: 80 }
			)
		).toMatchObject({ layer: 3, totalLayers: 50 });
	});

	it('layer numbers from the printer are positive whole numbers up to the limit, else unset', () => {
		const st = (cur: unknown, total: unknown) =>
			normalizeMoonraker({
				print_stats: { state: 'printing', info: { current_layer: cur, total_layer: total } }
			});
		expect(st(5, 120)).toMatchObject({ layer: 5, totalLayers: 120 });
		for (const bad of [0, -3, 1.5, 1e12, MAX_LAYER_COUNT + 1, '9', NaN]) {
			const s = st(bad, bad);
			expect(s.layer).toBeUndefined();
			expect(s.totalLayers).toBeUndefined();
		}
		// a bad printer total falls back to the file's
		expect(
			normalizeMoonraker(
				{ print_stats: { state: 'printing', info: { total_layer: 1e12 } } },
				{ layerCount: 80 }
			).totalLayers
		).toBe(80);
	});
});

describe('file metadata over the link', () => {
	it('is fetched once per file, over https on the link host, with the encoded name and the key', async () => {
		const m = await linkMock(
			{
				status: {
					...PRINTING,
					print_stats: { ...PRINTING.print_stats, filename: 'a b/c&d.gcode' }
				},
				metadata: () => META
			},
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig({ apiKey: 'KEY' })));
		const s = await until(() => seen.find((x) => x.totalLayers === 120));
		expect(s.remainingSec).toBe(Math.round(7200 * (1 - 0.3697)));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ virtual_sdcard: { progress: 0.5 } }, 1]
		});
		await until(() => seen.find((x) => x.progress === 50));
		expect(m.metaAsks).toEqual([
			{ path: '/server/files/metadata?filename=a%20b%2Fc%26d.gcode', key: 'KEY' }
		]);
		// the token request and the metadata request, both to the link host on 443, pinned
		expect(m.asked.map((a) => [a.hostname, a.port, a.pinned])).toEqual([
			[MOCK_HOST, 443, '93.184.216.34'],
			[MOCK_HOST, 443, '93.184.216.34']
		]);
		expect(seen.at(-1)?.totalLayers).toBe(120);
	});

	it('is fetched again for a new file name', async () => {
		const m = await linkMock({ status: PRINTING, metadata: () => META }, cleanup);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.totalLayers === 120));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ print_stats: { filename: 'next.gcode' } }, 1]
		});
		await until(() => m.metaAsks.length === 2, 9000);
		expect(m.metaAsks[1].path).toBe('/server/files/metadata?filename=next.gcode');
	}, 12000);

	it('missing, erroring, redirecting, hostile and oversized answers are silent and never retried', async () => {
		const answers: (unknown | number)[] = [
			404,
			500,
			302,
			{ error: { message: 'File not found' } },
			'not json',
			{ result: { estimated_time: 'soon', layer_count: -4 } },
			JSON.stringify({ result: { pad: 'x'.repeat(1.2 * 1024 * 1024) } })
		];
		for (const a of answers) {
			const m = await linkMock({ status: PRINTING, metadata: () => a }, cleanup);
			const seen = collect(adapters.moonraker(linkConfig()));
			const s = await until(() => seen.find((x) => x.state === 'printing'));
			await until(() => m.metaAsks.length === 1);
			await new Promise((r) => setTimeout(r, 150));
			expect(m.metaAsks).toHaveLength(1);
			expect(seen.at(-1)?.totalLayers).toBeUndefined();
			expect(s.remainingSec).toBe(Math.round(1000 / 0.3697 - 1000)); // extrapolation as before
			while (cleanup.length) await cleanup.pop()!();
			vi.restoreAllMocks();
		}
	});

	it('is not asked while idle, and a name with control characters is never asked', async () => {
		const m = await linkMock(
			{ status: { print_stats: { state: 'standby', filename: '' } } },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.state === 'idle'));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ print_stats: { state: 'printing', filename: 'a\nb.gcode' } }, 1]
		});
		await until(() => seen.find((x) => x.state === 'printing'));
		await new Promise((r) => setTimeout(r, 150));
		expect(m.metaAsks).toEqual([]);
	});
});

describe('metadata requests are bounded', () => {
	/** A request that stays in flight until `finish()` is called. */
	function queue(max = META_MAX_ASKS) {
		const asked: string[] = [];
		const pending: (() => void)[] = [];
		const q = new MetaQueue(
			(name) =>
				new Promise<void>((r) => {
					asked.push(name);
					pending.push(r);
				}),
			() => true,
			META_MIN_INTERVAL_MS,
			max
		);
		const finish = async () => {
			pending.shift()?.();
			await vi.advanceTimersByTimeAsync(0);
		};
		return { q, asked, finish };
	}

	it('a name that changes on every message gives one in-flight request, spaced, latest name wins', async () => {
		vi.useFakeTimers();
		const { q, asked, finish } = queue();
		for (let i = 0; i < 1000; i++) q.want(`f${i}.gcode`);
		expect(asked).toEqual(['f0.gcode']); // one at once, the rest only remembered
		await finish(); // answered, but the interval has not passed
		for (let i = 1000; i < 2000; i++) q.want(`f${i}.gcode`);
		expect(asked).toEqual(['f0.gcode']);
		await vi.advanceTimersByTimeAsync(META_MIN_INTERVAL_MS);
		expect(asked).toEqual(['f0.gcode', 'f1999.gcode']); // only the latest name
		q.stop();
	});

	it('never more than one in flight, however slow the answer', async () => {
		vi.useFakeTimers();
		const { q, asked, finish } = queue();
		q.want('a.gcode');
		await vi.advanceTimersByTimeAsync(60_000);
		q.want('b.gcode');
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toEqual(['a.gcode']);
		await finish();
		expect(asked).toEqual(['a.gcode', 'b.gcode']);
		q.stop();
	});

	it('the cap holds', async () => {
		vi.useFakeTimers();
		const { q, asked, finish } = queue(3);
		for (let i = 0; i < 10; i++) {
			q.want(`f${i}.gcode`);
			await vi.advanceTimersByTimeAsync(META_MIN_INTERVAL_MS);
			await finish();
		}
		expect(asked).toHaveLength(3);
		q.stop();
	});

	it('over a real connection, a file name that changes on every message costs one GET', async () => {
		const m = await linkMock({ status: PRINTING, metadata: () => META }, cleanup);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.state === 'printing'));
		for (let i = 0; i < 100; i++)
			m.ws.broadcast({
				jsonrpc: '2.0',
				method: 'notify_status_update',
				params: [{ print_stats: { filename: `n${i}.gcode` } }, 1]
			});
		await new Promise((r) => setTimeout(r, 400));
		expect(m.metaAsks.length).toBe(1);
	});
});
