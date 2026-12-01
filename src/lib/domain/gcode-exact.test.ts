import { describe, expect, it } from 'vitest';
import { scanGcode, type GcodeObjectResult } from './gcode-objects.ts';
import {
	GCODE_STATS_MAX_BYTES,
	encodeGcodeStats,
	exactFromScan,
	parseGcodeStats,
	stripCopyTail
} from './gcode-exact.ts';

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const good = (over: Record<string, unknown> = {}) => ({
	v: 1,
	plates: [
		{ index: 1, exact: [{ name: 'Wheel', seconds: 120.5, mm: { '1': 10, '2': 3.5 } }], ...over }
	]
});

describe('exactFromScan', () => {
	it('merges copies, strips the tail and shifts tools to 1-based filament keys', () => {
		const r = scanGcode(
			[
				'M83',
				'T1',
				'EXCLUDE_OBJECT_START NAME=Rim_id_0_copy_0',
				'G1 X10 Y0 E2 F6000',
				'EXCLUDE_OBJECT_END NAME=Rim_id_0_copy_0',
				'EXCLUDE_OBJECT_START NAME=Rim_id_0_copy_1',
				'G1 X20 Y0 E3 F6000',
				'EXCLUDE_OBJECT_END NAME=Rim_id_0_copy_1'
			].join('\n')
		);
		const e = exactFromScan(r)!;
		expect(e).toHaveLength(1);
		expect(e[0].name).toBe('Rim');
		expect(e[0].mm).toEqual({ '2': 5 });
		expect(stripCopyTail('A_id_3_copy_12')).toBe('A');
	});
	it('is null without object markers', () => {
		expect(exactFromScan(scanGcode('G1 X1 Y1 E1 F6000'))).toBeNull();
	});
});

describe('G-code object names are cleaned like the 3MF reader cleans object names', () => {
	const bad = 'A\u0000B\ud83dC‮D⁦E';
	const result = (names: string[]): GcodeObjectResult => ({
		hasMarkers: true,
		objects: new Map(names.map((n) => [n, { seconds: 10, mmByTool: { 0: 5 } }])),
		totalSeconds: 10 * names.length,
		footerMm: [],
		footerGrams: [],
		lines: 0
	});

	it('exactFromScan: control, bidi and lone surrogate characters are gone, the result is well formed', () => {
		const e = exactFromScan(result([`${bad}_id_1_copy_0`, 'Plain_Name_id_0_copy_0'])!)!;
		expect(e.map((o) => o.name)).toEqual(['A B C D E', 'Plain_Name']);
		for (const o of e) expect(o.name === o.name.toWellFormed()).toBe(true);
	});

	it('parseGcodeStats cleans the same way and never splits a surrogate pair at the cap', () => {
		const emoji = '\u{1f600}';
		const r = parseGcodeStats(
			enc(
				good({
					exact: [
						{ name: `${bad}_id_1_copy_0`, seconds: 1, mm: {} },
						{ name: `${'x'.repeat(119)}${emoji}tail`, seconds: 1, mm: {} }
					]
				})
			)
		)!;
		const names = r.get(1)!.map((o) => o.name);
		expect(names[0]).toBe('A B C D E');
		expect(names[1]).toBe('x'.repeat(119));
		for (const n of names) expect(n === n.toWellFormed()).toBe(true);
	});

	it('exactFromScan and parseGcodeStats cut a long name at the same place as the reader (120)', () => {
		const long = `${'y'.repeat(150)}_id_0_copy_0`;
		const a = exactFromScan(result([long])!)![0].name;
		const b = parseGcodeStats(enc(good({ exact: [{ name: long, seconds: 1, mm: {} }] })))!.get(
			1
		)![0].name;
		expect(a).toBe('y'.repeat(120));
		expect(b).toBe(a);
	});
});

describe('parseGcodeStats', () => {
	it('round-trips what the browser writes', () => {
		const plates = new Map([[2, [{ name: 'Rim', seconds: 33.3, mm: { '1': 4.4 } }]]]);
		expect(parseGcodeStats(encodeGcodeStats(plates))).toEqual(plates);
	});
	it('accepts a well-formed entry', () => {
		expect(parseGcodeStats(enc(good()))!.get(1)![0]).toEqual({
			name: 'Wheel',
			seconds: 120.5,
			mm: { '1': 10, '2': 3.5 }
		});
	});
	it('ignores unknown versions and wrong shapes', () => {
		for (const bad of [
			{ v: 2, plates: [] },
			{ plates: [] },
			{ v: 1 },
			{ v: 1, plates: {} },
			[],
			null,
			'x',
			{ v: 1, plates: [null] },
			{ v: 1, plates: [{ index: 1 }] },
			{ v: 1, plates: [{ index: 1, exact: [{ name: 1, seconds: 1, mm: {} }] }] },
			{ v: 1, plates: [{ index: 1, exact: [{ name: 'a', seconds: 1, mm: [] }] }] }
		])
			expect(parseGcodeStats(enc(bad))).toBeNull();
	});
	it('rejects bad numbers: negative, NaN (null in JSON), infinite, huge, strings', () => {
		const withObj = (o: object) => enc(good({ exact: [{ name: 'a', seconds: 1, mm: {}, ...o }] }));
		expect(parseGcodeStats(withObj({ seconds: -1 }))).toBeNull();
		expect(parseGcodeStats(withObj({ seconds: null }))).toBeNull(); // JSON.stringify(NaN)
		expect(parseGcodeStats(withObj({ seconds: '5' }))).toBeNull();
		expect(parseGcodeStats(withObj({ seconds: 1e12 }))).toBeNull();
		expect(parseGcodeStats(withObj({ mm: { '1': -2 } }))).toBeNull();
		expect(parseGcodeStats(withObj({ mm: { '1': 1e12 } }))).toBeNull();
		expect(parseGcodeStats(withObj({ mm: { x: 1 } }))).toBeNull();
		expect(parseGcodeStats(withObj({ mm: { '0': 1 } }))).toBeNull();
		expect(
			parseGcodeStats(
				new TextEncoder().encode(
					'{"v":1,"plates":[{"index":1,"exact":[{"name":"a","seconds":1e999,"mm":{}}]}]}'
				)
			)
		).toBeNull();
	});
	it('rejects bad plate indexes, duplicates and too many items', () => {
		for (const index of [0, -1, 1.5, 10000, '1', null])
			expect(parseGcodeStats(enc(good({ index })))).toBeNull();
		const p = good().plates[0];
		expect(parseGcodeStats(enc({ v: 1, plates: [p, p] }))).toBeNull();
		expect(
			parseGcodeStats(
				enc({ v: 1, plates: Array.from({ length: 129 }, (_, i) => ({ ...p, index: i + 1 })) })
			)
		).toBeNull();
		const many = Array.from({ length: 1001 }, (_, i) => ({ name: `o${i}`, seconds: 1, mm: {} }));
		expect(parseGcodeStats(enc(good({ exact: many })))).toBeNull();
		const fils = Object.fromEntries(
			Array.from({ length: 33 }, (_, i) => [String((i % 9) + 1) + (i > 8 ? i : ''), 1])
		);
		expect(parseGcodeStats(enc(good({ exact: [{ name: 'a', seconds: 1, mm: fils }] })))).toBeNull();
	});
	it('rejects an oversized or unreadable entry without throwing', () => {
		expect(parseGcodeStats(new Uint8Array(GCODE_STATS_MAX_BYTES + 1).fill(32))).toBeNull();
		expect(parseGcodeStats(new Uint8Array(0))).toBeNull();
		expect(parseGcodeStats(new TextEncoder().encode('{not json'))).toBeNull();
		expect(parseGcodeStats(Uint8Array.from([0xff, 0xfe, 0x00]))).toBeNull();
	});
	it('cleans and caps names, strips a copy tail and merges duplicates', () => {
		const long = 'x'.repeat(500);
		const r = parseGcodeStats(
			enc(
				good({
					exact: [
						{ name: '  Bad\u0000\nName_id_1_copy_0 ', seconds: 1, mm: { '1': 1 } },
						{ name: 'Bad  Name_id_2_copy_0', seconds: 2, mm: { '1': 2 } },
						{ name: long, seconds: 1, mm: {} }
					]
				})
			)
		)!;
		const names = r.get(1)!.map((o) => o.name);
		// cleaned like the 3MF reader cleans object names: spaces collapsed, 120 characters at most
		expect(names).toContain('Bad Name');
		expect(names.find((n) => n.startsWith('xxx'))!.length).toBe(120);
		const merged = r.get(1)!.find((o) => o.name === 'Bad Name')!;
		expect(merged.seconds).toBe(3);
		expect(merged.mm).toEqual({ '1': 3 });
		for (const n of names) expect([...n].some((c) => c.charCodeAt(0) < 32)).toBe(false);
	});
	it('rejects an object whose name is empty after cleaning', () => {
		expect(
			parseGcodeStats(enc(good({ exact: [{ name: ' \u0000 ', seconds: 1, mm: {} }] })))
		).toBeNull();
	});
	it('a prototype-pollution key is just a rejected filament key', () => {
		const raw =
			'{"v":1,"plates":[{"index":1,"exact":[{"name":"a","seconds":1,"mm":{"__proto__":1}}]}]}';
		expect(parseGcodeStats(new TextEncoder().encode(raw))).toBeNull();
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});
});
