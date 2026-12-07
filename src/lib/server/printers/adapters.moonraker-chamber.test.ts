/**
 * Klipper (Moonraker) through a link: the chamber temperature. The adapter subscribes at once
 * (as before), asks `printer.objects.list`, and adds `temperature_sensor chamber` by a second
 * subscribe when the printer names it. Mock sockets only: nothing here contacts a printer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { adapters } from './adapters';
import {
	CHAMBER_OBJECT,
	MAX_LISTED_OBJECTS,
	MAX_OBJECT_NAME,
	normalizeMoonraker,
	pickChamberObject
} from './adapters/moonraker';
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

/** Invented, COSMOS-shaped object list: about 200 names, one chamber sensor among them. */
const cosmosList = (extra: string[] = []) => [
	'webhooks',
	'print_stats',
	'virtual_sdcard',
	'display_status',
	'extruder',
	'heater_bed',
	'temperature_sensor mcu_temp',
	'temperature_sensor host_temp',
	'temperature_sensor raspberry_pi',
	'temperature_sensor toolhead',
	'temperature_fan exhaust_fan',
	'heater_generic dryer',
	...Array.from({ length: 180 }, (_, i) => `fan_generic aux${i}`),
	...extra
];

describe('pickChamberObject', () => {
	it('a COSMOS-like list picks the chamber sensor', () => {
		expect(pickChamberObject(cosmosList([CHAMBER_OBJECT]))).toBe(CHAMBER_OBJECT);
	});
	it('accepts the three read-only kinds', () => {
		expect(pickChamberObject(['heater_generic chamber'])).toBe('heater_generic chamber');
		expect(pickChamberObject(['temperature_fan chamber'])).toBe('temperature_fan chamber');
		expect(pickChamberObject(['temperature_sensor chamber_temp'])).toBe(
			'temperature_sensor chamber_temp'
		);
		expect(pickChamberObject(['temperature_sensor enclosure'])).toBe(
			'temperature_sensor enclosure'
		);
		expect(pickChamberObject(['temperature_sensor Box'])).toBe('temperature_sensor Box');
	});
	it('prefers the allow-list order, then kind, then the substring tier', () => {
		// name tier beats kind
		expect(pickChamberObject(['temperature_sensor enclosure', 'heater_generic chamber'])).toBe(
			'heater_generic chamber'
		);
		// same name: kind order
		expect(
			pickChamberObject(['temperature_fan chamber', 'heater_generic chamber', CHAMBER_OBJECT])
		).toBe(CHAMBER_OBJECT);
		expect(pickChamberObject(['temperature_fan chamber', 'heater_generic chamber'])).toBe(
			'heater_generic chamber'
		);
		// allow-list beats substring
		expect(
			pickChamberObject(['temperature_sensor my_chamber', 'temperature_sensor chamber_fan'])
		).toBe('temperature_sensor chamber_fan');
		// substring tier: alphabetical, independent of list order
		const a = ['temperature_sensor zz_chamber', 'temperature_sensor aa_enclosure_x'];
		expect(pickChamberObject(a)).toBe('temperature_sensor aa_enclosure_x');
		expect(pickChamberObject([...a].reverse())).toBe('temperature_sensor aa_enclosure_x');
	});
	it('never picks unrelated sensors or other kinds', () => {
		expect(
			pickChamberObject([
				'temperature_sensor mcu',
				'temperature_sensor raspberry_pi',
				'temperature_sensor host',
				'temperature_sensor toolhead',
				'temperature_sensor boxer',
				'extruder',
				'heater_bed',
				'fan_generic chamber',
				'output_pin chamber',
				'chamber',
				'temperature_sensor ',
				'temperature_sensor'
			])
		).toBeUndefined();
	});
	it('hostile names are skipped', () => {
		const long = `temperature_sensor chamber${'x'.repeat(MAX_OBJECT_NAME)}`;
		expect(
			pickChamberObject([
				'temperature_sensor __proto__',
				'constructor',
				'temperature_sensor chamber\n',
				'temperature_sensor chamber"}',
				'temperature_sensor  chamber',
				long,
				1,
				null,
				{},
				['temperature_sensor chamber']
			])
		).toBeUndefined();
		expect(pickChamberObject(['temperature_sensor chamber__proto__'])).toBe(
			'temperature_sensor chamber__proto__'
		);
	});
});

describe('normalizeMoonraker: other chamber objects', () => {
	it('reads each accepted object, ignores unrelated ones and own-property tricks', () => {
		for (const key of [
			'heater_generic chamber',
			'temperature_fan chamber',
			'temperature_sensor chamber_temp',
			'temperature_sensor enclosure'
		])
			expect(normalizeMoonraker({ [key]: { temperature: 28.04 } }).chamberC).toBe(28);
		expect(
			normalizeMoonraker({ 'temperature_sensor mcu_temp': { temperature: 50 } }).chamberC
		).toBeUndefined();
		expect(
			normalizeMoonraker(JSON.parse('{"__proto__":{"temperature":5}}') as never).chamberC
		).toBeUndefined();
	});
});

describe('chamber discovery through a link', () => {
	const cases: [string, string[], string | undefined][] = [
		['COSMOS-like list', cosmosList([CHAMBER_OBJECT]), CHAMBER_OBJECT],
		['heater_generic only', cosmosList(['heater_generic chamber']), 'heater_generic chamber'],
		['temperature_fan only', cosmosList(['temperature_fan chamber']), 'temperature_fan chamber'],
		[
			'temperature_sensor chamber_temp',
			cosmosList(['temperature_sensor chamber_temp']),
			'temperature_sensor chamber_temp'
		],
		['enclosure', cosmosList(['temperature_sensor enclosure']), 'temperature_sensor enclosure'],
		[
			'several candidates',
			cosmosList(['temperature_fan chamber', 'temperature_sensor enclosure', CHAMBER_OBJECT]),
			CHAMBER_OBJECT
		],
		['only unrelated sensors', cosmosList(), undefined]
	];
	for (const [label, objects, chosen] of cases)
		it(`${label}: ${chosen ? 'one object, temperature only' : 'one subscribe, no chamberC'}`, async () => {
			const status: Record<string, unknown> = { ...STATUS };
			delete status[CHAMBER_OBJECT];
			if (chosen) status[chosen] = { temperature: 33.3 };
			const m = await linkMock({ status, objects }, cleanup);
			const seen = collect(adapters.moonraker(linkConfig()));
			await until(() => seen.find((x) => x.state === 'printing'));
			await until(() => m.methods.includes('printer.objects.list'));
			if (!chosen) {
				await wait(150);
				expect(m.subscribes).toHaveLength(1);
				expect(seen.every((x) => x.chamberC === undefined)).toBe(true);
				return;
			}
			const s = await until(() => seen.find((x) => x.chamberC !== undefined));
			expect(s.chamberC).toBe(33.3);
			await until(() => m.subscribes.length === 2);
			const added = Object.keys(m.subscribes[1]).filter((k) => !(k in m.subscribes[0]));
			expect(added).toEqual([chosen]);
			expect(m.subscribes[1][chosen]).toEqual(['temperature']);
			for (const method of m.methods)
				expect(['printer.objects.subscribe', 'printer.objects.list', 'server.info']).toContain(
					method
				);
		});

	it('a refused subscribe for a heater_generic chamber falls back to the plain set', async () => {
		const m = await linkMock(
			{ status: STATUS, objects: ['heater_generic chamber'], refuseChamber: true },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => m.subscribes.length === 3);
		expect(m.subscribes[2]).not.toHaveProperty('heater_generic chamber');
		expect(seen.some((x) => x.state === 'printing')).toBe(true);
	});
});

describe('the link reads only the chamber it subscribed', () => {
	it('a notify with an unsubscribed, better-ranked chamber object changes nothing', async () => {
		const m = await linkMock(
			{
				status: {
					...STATUS,
					[CHAMBER_OBJECT]: undefined,
					'heater_generic chamber_heater': { temperature: 30 }
				},
				objects: ['heater_generic chamber_heater']
			},
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.chamberC === 30));
		await until(() => m.subscribes.length === 2);
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [
				{
					[CHAMBER_OBJECT]: { temperature: 99 },
					'temperature_sensor enclosure': { temperature: 99 }
				},
				1
			]
		});
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ 'heater_generic chamber_heater': { temperature: 31 } }, 2]
		});
		await until(() => seen.find((x) => x.chamberC === 31));
		expect(seen.every((x) => x.chamberC !== 99)).toBe(true);
	});

	it('after a refused chamber subscribe no chamber is read, even if a notify carries one', async () => {
		const m = await linkMock(
			{ status: STATUS, objects: [CHAMBER_OBJECT], refuseChamber: true },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => m.subscribes.length === 3);
		await until(() => seen.find((x) => x.state === 'printing'));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ [CHAMBER_OBJECT]: { temperature: 44 }, extruder: { temperature: 211 } }, 1]
		});
		await until(() => seen.find((x) => x.nozzleC === 211));
		expect(seen.every((x) => x.chamberC === undefined)).toBe(true);
	});

	it('a printer that lists no chamber never shows one from a notify', async () => {
		const m = await linkMock(
			{ status: { ...STATUS, [CHAMBER_OBJECT]: undefined }, objects: cosmosList() },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => m.methods.includes('printer.objects.list'));
		m.ws.broadcast({
			jsonrpc: '2.0',
			method: 'notify_status_update',
			params: [{ [CHAMBER_OBJECT]: { temperature: 44 }, extruder: { temperature: 212 } }, 1]
		});
		await until(() => seen.find((x) => x.nozzleC === 212));
		expect(seen.every((x) => x.chamberC === undefined)).toBe(true);
	});

	it('normalizeMoonraker: an explicit key reads only that own property, null reads none', () => {
		const st = {
			[CHAMBER_OBJECT]: { temperature: 20 },
			'heater_generic chamber': { temperature: 30 }
		};
		expect(normalizeMoonraker(st, undefined, 'heater_generic chamber').chamberC).toBe(30);
		expect(normalizeMoonraker(st, undefined, null).chamberC).toBeUndefined();
		expect(normalizeMoonraker(st, undefined, 'toString').chamberC).toBeUndefined();
		expect(normalizeMoonraker(st).chamberC).toBe(20); // no key given: the pick over the keys
	});

	it('a hostile list: over 1000 entries, non-strings, long names, __proto__ and constructor', async () => {
		const junk = Array.from({ length: MAX_LISTED_OBJECTS }, (_, i) => `x${i}`);
		const objects = [
			'temperature_sensor __proto__',
			'temperature_sensor constructor',
			1,
			null,
			{},
			`temperature_sensor chamber${'y'.repeat(MAX_OBJECT_NAME)}`,
			...junk,
			CHAMBER_OBJECT // past the cap
		] as unknown as string[];
		const m = await linkMock(
			{ status: { ...STATUS, [CHAMBER_OBJECT]: undefined }, objects },
			cleanup
		);
		const seen = collect(adapters.moonraker(linkConfig()));
		await until(() => seen.find((x) => x.state === 'printing'));
		await until(() => m.methods.includes('printer.objects.list'));
		await wait(150);
		expect(m.subscribes).toHaveLength(1);
		expect(seen.every((x) => x.chamberC === undefined)).toBe(true);
	});
});
