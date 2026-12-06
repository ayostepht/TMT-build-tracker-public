/**
 * Klipper (Moonraker) through a link: the chamber temperature. The adapter subscribes at once
 * (as before), asks `printer.objects.list`, and adds `temperature_sensor chamber` by a second
 * subscribe when the printer names it. Mock sockets only: nothing here contacts a printer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { adapters } from './adapters';
import { CHAMBER_OBJECT, MAX_LISTED_OBJECTS, normalizeMoonraker } from './adapters/moonraker';
import { linkConfig, linkMock } from './moonraker-link-mock';
import { setResolver } from './outbound';
import { resetFakeSocket } from './ws-test';
import type { AdapterHandle } from './types';

const cleanup: (() => unknown)[] = [];
beforeEach(() => setResolver(async () => ['93.184.216.34']));
afterEach(async () => {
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STATUS = {
	print_stats: { state: 'printing', filename: 'a.gcode', print_duration: 60 },
	display_status: { progress: 0.5 },
	extruder: { temperature: 210.2, target: 210 },
	heater_bed: { temperature: 60, target: 60 },
	[CHAMBER_OBJECT]: { temperature: 31.46 }
};

describe('normalizeMoonraker: chamber', () => {
	it('reads the chamber temperature', () => {
		expect(normalizeMoonraker(STATUS).chamberC).toBe(31.5);
	});
	it('no chamber object, or a bad value: no chamberC', () => {
		expect(normalizeMoonraker({ extruder: { temperature: 200 } }).chamberC).toBeUndefined();
		for (const bad of ['warm', null, {}, [], NaN])
			expect(
				normalizeMoonraker({ [CHAMBER_OBJECT]: { temperature: bad } }).chamberC
			).toBeUndefined();
		expect(normalizeMoonraker({ [CHAMBER_OBJECT]: 'x' }).chamberC).toBeUndefined();
	});
});

describe('chamber sensor through a link', () => {
	it('subscribes at once, asks for the list, then adds the chamber with only its temperature', async () => {
		const m = await linkMock({ status: STATUS, objects: ['print_stats', CHAMBER_OBJECT] }, cleanup);
		const seen = collect(adapters.moonraker(linkConfig()));
		const s = await until(() => seen.find((x) => x.chamberC !== undefined));
		expect(s.chamberC).toBe(31.5);
		await until(() => m.subscribes.length === 2);
		expect(m.subscribes[0]).not.toHaveProperty(CHAMBER_OBJECT);
		expect(m.subscribes[1][CHAMBER_OBJECT]).toEqual(['temperature']);
		expect(m.subscribes[1].print_stats).toBeNull(); // the base set is still asked for
		// only read requests, nothing else
		for (const method of m.methods)
			expect(['printer.objects.subscribe', 'printer.objects.list', 'server.info']).toContain(
				method
			);
	});

	it('a status update of the chamber alone moves chamberC', async () => {
		const m = await linkMock({ status: STATUS, objects: [CHAMBER_OBJECT] }, cleanup);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.chamberC === 31.5));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ [CHAMBER_OBJECT]: { temperature: 44 } }, 1]
		});
		await until(() => seen.find((x) => x.chamberC === 44));
		expect(seen.at(-1)).toMatchObject({ chamberC: 44, progress: 50 });
	});

	it('a printer without a chamber sensor gets one subscribe only', async () => {
		const m = await linkMock({ status: STATUS, objects: ['print_stats', 'extruder'] }, cleanup);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.state === 'printing'));
		await until(() => m.methods.includes('printer.objects.list'));
		await wait(150);
		expect(m.subscribes).toHaveLength(1);
	});

	it('a list that never comes, or fails, leaves the plain subscription working', async () => {
		for (const objects of ['silent', 'error'] as const) {
			const m = await linkMock({ status: STATUS, objects }, cleanup);
			const seen = collect(adapters.moonraker(linkConfig()));
			await until(() => seen.find((x) => x.state === 'printing'));
			await wait(100);
			expect(m.subscribes).toHaveLength(1);
			while (cleanup.length) await cleanup.pop()!();
			vi.restoreAllMocks();
		}
	});

	it('a refused fuller subscribe is retried with the plain set', async () => {
		const m = await linkMock(
			{ status: STATUS, objects: [CHAMBER_OBJECT], refuseChamber: true },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => m.subscribes.length === 3);
		expect(m.subscribes[2]).not.toHaveProperty(CHAMBER_OBJECT);
		expect(seen.some((x) => x.state === 'printing')).toBe(true);
	});

	it('the list is capped: a sensor past the cap, junk entries and long names are ignored', async () => {
		const junk = Array.from({ length: MAX_LISTED_OBJECTS }, (_, i) => `x${i}`);
		const beyond = await linkMock({ status: STATUS, objects: [...junk, CHAMBER_OBJECT] }, cleanup);
		const a = collect(adapters.moonraker(linkConfig()));
		await until(() => a.find((x) => x.state === 'printing'));
		await until(() => beyond.methods.includes('printer.objects.list'));
		await wait(150);
		expect(beyond.subscribes).toHaveLength(1);
		while (cleanup.length) await cleanup.pop()!();
		vi.restoreAllMocks();
		const odd = await linkMock(
			{
				status: STATUS,
				objects: [1, null, {}, `${CHAMBER_OBJECT}${'x'.repeat(100)}`] as unknown as string[]
			},
			cleanup
		);
		const b = collect(adapters.moonraker(linkConfig()));
		await until(() => b.find((x) => x.state === 'printing'));
		await until(() => odd.methods.includes('printer.objects.list'));
		await wait(150);
		expect(odd.subscribes).toHaveLength(1);
	});
});
