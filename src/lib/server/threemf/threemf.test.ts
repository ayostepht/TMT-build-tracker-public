import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8, strFromU8, unzipSync } from 'fflate';
import { parseThreeMf, parseThreeMfBytes, parseThreeMfFile, ThreeMfError } from './index';
import { toStoredSummary } from '#lib/domain/threemf.ts';
import { makePlainThreeMf, makeProjectThreeMf, TINY_PNG } from './fixtures';

async function* chunks(bytes: Uint8Array, size: number) {
	for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

describe('Bambu Studio project, sliced', () => {
	const bytes = makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['PETG', 'TPU'],
		plates: [
			{
				name: 'WING LEFT',
				objects: [{ name: '3DTMT C1 WING LEFT REV B.step' }],
				prediction: 45036,
				weight: 612.4,
				filaments: { 1: 612.4 }
			},
			{
				name: 'WHEEL RIM (PRINT X4)',
				objects: [{ name: '3DTMT O WHEEL RIM REV B.STEP' }],
				prediction: 34992,
				filaments: { 1: 100.5, 2: 20.25 }
			},
			{
				name: 'TIRES',
				objects: [{ name: '3DTMT P TIRE REV A.STEP', extruder: 2, instances: 16 }]
			}
		]
	});

	it('reads printer, filaments, plates, times, grams and thumbnails', async () => {
		const s = await parseThreeMfBytes(bytes);
		expect(s.kind).toBe('project');
		expect(s.sliced).toBe(true);
		expect(s.app).toBe('BambuStudio-02.06.00.51');
		expect(s.printer).toBe('Bambu Lab H2D');
		expect(s.nozzle).toBe(0.4);
		expect(s.layerHeight).toBe(0.2);
		expect(s.filaments).toEqual([
			{ index: 1, type: 'PETG', color: '#00FF00', name: 'Bambu PETG Basic' },
			{ index: 2, type: 'TPU', color: '#FFFF00', name: 'Bambu TPU Basic' }
		]);
		expect(s.plates.map((p) => p.index)).toEqual([1, 2, 3]);
		const [wing, rim, tires] = s.plates;
		expect(wing).toMatchObject({ name: 'WING LEFT', estSeconds: 45036, grams: 612.4, runsHint: 1 });
		expect(wing.filamentGrams).toEqual({ '1': 612.4 });
		expect(wing.thumbnail).toEqual(TINY_PNG);
		expect(rim.runsHint).toBe(4);
		expect(rim.grams).toBe(120.75); // no weight in the file: sum of the filaments
		expect(rim.filamentGrams).toEqual({ '1': 100.5, '2': 20.25 });
		expect(tires.estSeconds).toBeNull();
		expect(tires.objects).toEqual([
			{ id: expect.any(String), name: '3DTMT P TIRE REV A.STEP', filamentIndex: 2, count: 16 }
		]);
		expect(s.warnings).toEqual([]);
	});

	it('gives the same result from a stream of tiny chunks and from a file', async () => {
		const a = await parseThreeMfBytes(bytes);
		const b = await parseThreeMf(chunks(bytes, 97));
		expect(b).toEqual(a);
	});

	it('never inflates 3D/Objects', async () => {
		// Corrupt the deflated geometry entry: reading it would fail, skipping it must not.
		const z = makeProjectThreeMf({
			plates: [{ objects: [{ name: 'x' }] }],
			extra: { '3D/Objects/big.model': strToU8('<mesh>'.repeat(5000)) }
		});
		const name = strToU8('3D/Objects/big.model');
		let at = -1;
		outer: for (let i = 0; i < z.length - name.length; i++) {
			for (let j = 0; j < name.length; j++) if (z[i + j] !== name[j]) continue outer;
			at = i;
			break;
		}
		expect(at).toBeGreaterThan(0);
		const bad = z.slice();
		for (let k = 0; k < 8; k++) bad[at + name.length + k] = 0xff;
		const s = await parseThreeMfBytes(bad);
		expect(s.plates).toHaveLength(1);
	});
});

describe('Bambu Studio project, not sliced', () => {
	it('has no times or grams but keeps everything else', async () => {
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				plates: [{ name: 'A', objects: [{ name: 'one' }, { name: 'one' }, { name: 'two' }] }]
			})
		);
		expect(s.sliced).toBe(false);
		const p = s.plates[0];
		expect(p.estSeconds).toBeNull();
		expect(p.grams).toBeNull();
		expect(p.filamentGrams).toEqual({});
		// two objects both named "one" collapse into a count
		expect(p.objects.map((o) => [o.name, o.count])).toEqual([
			['one', 2],
			['two', 1]
		]);
	});
});

describe('OrcaSlicer family (Elegoo Slicer)', () => {
	it('copes with the Orca quirks', async () => {
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				app: 'OrcaSlicer-2.3.0',
				printerModel: '',
				printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle',
				filamentTypes: ['PLA', 'PLA', 'TPU'],
				filamentColours: ['#FFFFFFFF', '#FF0000FF', 'garbage'],
				filamentIds: ['Elegoo PLA @0.4', 'Elegoo PLA @0.4', ''],
				sliced: true,
				plates: [
					{
						// empty name -> "Plate 1"; absolute thumbnail path as Orca writes it
						name: '',
						thumbnailFile: '/tmp/orca_abc/Metadata/plate_1.png',
						objects: [{ name: 'Body &amp; Soul', volume: true, extruder: 2 }],
						prediction: 3600.4,
						filaments: { 1: 10, 2: 5.5 }
					}
				]
			})
		);
		expect(s.app).toBe('OrcaSlicer-2.3.0');
		expect(s.printer).toBe('Elegoo Centauri Carbon');
		expect(s.filaments.map((f) => f.color)).toEqual(['#FFFFFF', '#FF0000', null]);
		expect(s.filaments[2].name).toBeUndefined();
		const p = s.plates[0];
		expect(p.name).toBe('Plate 1');
		expect(p.estSeconds).toBe(3600);
		expect(p.grams).toBe(15.5);
		expect(p.thumbnail).toBeDefined();
		// the double-escaped entity from the exporter is decoded
		expect(p.objects[0]).toMatchObject({ name: 'Body & Soul', filamentIndex: 2 });
	});

	it('decodes HTML entities in plate and object names', async () => {
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				plates: [{ name: 'PETG &amp; TPU &#8211; &quot;A&quot;', objects: [{ name: 'R&D' }] }]
			})
		);
		expect(s.plates[0].name).toBe('PETG & TPU – "A"');
		expect(s.plates[0].objects[0].name).toBe('R&D');
	});
});

describe('plain 3MF', () => {
	it('lists objects once with duplicate counts on a single plate', async () => {
		const bytes = makePlainThreeMf({
			app: 'Fusion360',
			objects: [{ id: 1, name: 'Bracket &amp; Co' }, { id: 2, name: 'Plug' }, { id: 3 }],
			items: [1, 2, 2, 2, 3]
		});
		const s = await parseThreeMf(chunks(bytes, 53));
		expect(s.kind).toBe('plain');
		expect(s.sliced).toBe(false);
		expect(s.app).toBe('Fusion360');
		expect(s.plates).toHaveLength(1);
		expect(s.plates[0].objects.map((o) => [o.name, o.count])).toEqual([
			['Bracket & Co', 1],
			['Plug', 3],
			['Object 3', 1]
		]);
		expect(s.filaments).toEqual([]);
	});

	it('scans only a bounded amount of a huge model', async () => {
		const bytes = makePlainThreeMf({
			objects: [{ id: 1, name: 'First' }],
			padBytes: 200_000
		});
		const s = await parseThreeMfBytes(bytes, { maxModelBytes: 50_000 });
		expect(s.warnings.join(' ')).toMatch(/very large/);
		expect(s.plates[0].objects[0].name).toBe('First');
	});
});

describe('limits and bad input', () => {
	it('refuses oversized config entries', async () => {
		const bytes = makeProjectThreeMf({ plates: [{ objects: [{ name: 'x' }] }] });
		await expect(parseThreeMfBytes(bytes, { maxConfigBytes: 100 })).rejects.toThrow(ThreeMfError);
	});

	it('drops oversized thumbnails with a warning and falls back to the small one', async () => {
		const bytes = makeProjectThreeMf({
			plates: [{ objects: [{ name: 'x' }] }],
			extra: { 'Metadata/plate_1.png': new Uint8Array(5000).map((_, i) => i % 251) }
		});
		const s = await parseThreeMfBytes(bytes, { maxThumbBytes: 1000 });
		expect(s.plates[0].thumbnail).toEqual(TINY_PNG); // falls back to the small one
		expect(s.warnings.join(' ')).toMatch(/oversized thumbnail/);
	});

	it('refuses zips with too many entries', async () => {
		const files: Record<string, Uint8Array> = {};
		for (let i = 0; i < 30; i++) files[`f${i}.txt`] = strToU8('x');
		await expect(parseThreeMfBytes(zipSync(files), { maxEntries: 10 })).rejects.toThrow(/too many/);
	});

	it('rejects things that are not 3MF files', async () => {
		await expect(parseThreeMfBytes(strToU8('hello world, definitely not a zip'))).rejects.toThrow(
			ThreeMfError
		);
		await expect(parseThreeMfBytes(zipSync({ 'readme.txt': strToU8('hi') }))).rejects.toThrow(
			/not a 3MF/
		);
	});
});

// The real MakeGood H-series profile (88 MB, unsliced). Never in git: point MAKEGOOD_H_3MF at it.
const realFile = process.env.MAKEGOOD_H_3MF;
describe.skipIf(!realFile || !existsSync(realFile))('real H-series file', () => {
	it('parses 21 plates quickly', async () => {
		const t0 = performance.now();
		const s = await parseThreeMfFile(realFile!);
		const ms = performance.now() - t0;
		console.log(
			`H file: ${s.plates.length} plates, ${s.filaments.length} filaments, ${s.plates.reduce((a, p) => a + p.objects.length, 0)} distinct objects, ${Math.round(ms)} ms`
		);
		expect(s.kind).toBe('project');
		expect(s.sliced).toBe(false);
		expect(s.printer).toBe('Bambu Lab H2D');
		expect(s.plates).toHaveLength(21);
		expect(s.plates[11].runsHint).toBe(4);
		expect(s.plates[19].runsHint).toBe(4);
		expect(s.plates.every((p) => p.thumbnail && p.thumbnail.length > 100)).toBe(true);
		const tires = s.plates[18].objects.find((o) => /TIRE/.test(o.name));
		expect(tires?.count).toBe(16);
		expect(ms).toBeLessThan(30_000);
	});
});

describe('Orca-family project saved from the slicer without slicing', () => {
	// ElegooSlicer / Orca 2.4 keep slice_info.config as a header only: no <plate>, no prediction or weight.
	// plate_1.json (bbox, first layer time) is there, which makes the file look sliced to its owner.
	const bytes = makeProjectThreeMf({
		app: 'OrcaSlicer-2.4.0',
		headerOnlySliceInfo: true,
		printerModel: 'Elegoo Centauri Carbon',
		printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle',
		plates: [{ name: 'CUP', objects: [{ name: 'Cup holder' }] }],
		extra: {
			'Metadata/plate_1.json': strToU8(
				JSON.stringify({ bbox_all: [0, 0, 80, 80], first_layer_time: 120 })
			)
		}
	});

	it('is unsliced with no time or grams, and does not fail', async () => {
		const s = await parseThreeMfBytes(bytes);
		expect(s.kind).toBe('project');
		expect(s.sliced).toBe(false);
		expect(s.plates).toHaveLength(1);
		expect(s.plates[0]).toMatchObject({ estSeconds: null, grams: null, filamentGrams: {} });
		expect(s.plates[0].objects.map((o) => o.name)).toContain('Cup holder');
	});
});

describe('plate names and numbers from the file', () => {
	const file = (...plates: { name?: string; plateId?: string }[]) =>
		makeProjectThreeMf({
			plates: plates.map((p) => ({ ...p, objects: [{ name: 'Part' }] }))
		});

	// right-to-left override, zero-width space, next-line, left-to-right isolate (written as code points)
	const RLO = String.fromCodePoint(0x202e);
	const ZWSP = String.fromCodePoint(0x200b);
	const NEL = String.fromCodePoint(0x85);
	const LRI = String.fromCodePoint(0x2066);

	it('cleans and caps a plate name, and falls back when nothing is left', async () => {
		const s = await parseThreeMfBytes(
			file(
				{ name: `${RLO}EVIL${ZWSP}${NEL}\u007f  name ${'y'.repeat(200)}` },
				{ name: `${RLO}${ZWSP} ${LRI}` },
				{ name: '  Tidy   plate ' }
			)
		);
		expect(s.plates[0].name).toBe(`EVIL name ${'y'.repeat(70)}`);
		expect(s.plates[0].name).toHaveLength(80);
		expect(s.plates[1].name).toBe('Plate 2');
		expect(s.plates[2].name).toBe('Tidy plate');
	});

	it('reads the runs hint from the cleaned name', async () => {
		const s = await parseThreeMfBytes(file({ name: `WHEEL ${ZWSP}(x4)` }));
		expect(s.plates[0].runsHint).toBe(4);
	});

	it('refuses a plate number that is fractional, huge or above 9999', async () => {
		for (const id of ['1.5', '10000', '99999999999', '9007199254740993', '1e21']) {
			await expect(parseThreeMfBytes(file({ plateId: id }))).rejects.toThrow(ThreeMfError);
			await expect(parseThreeMfBytes(file({ plateId: id }))).rejects.toThrow(
				/whole numbers from 1 to 9999/
			);
		}
	});

	it('accepts 9999, and still drops zero, negative and missing plate numbers', async () => {
		const s = await parseThreeMfBytes(
			file(
				{ plateId: '9999' },
				{ plateId: '0' },
				{ plateId: '-3' },
				{ plateId: '' },
				{ plateId: '2' }
			)
		);
		expect(s.plates.map((p) => p.index)).toEqual([2, 9999]);
	});

	it('refuses a plate number used twice', async () => {
		await expect(
			parseThreeMfBytes(file({ plateId: '3' }, { plateId: '2' }, { plateId: '3' }))
		).rejects.toThrow(/lists plate 3 twice/);
		await expect(parseThreeMfBytes(file({ plateId: '2' }, { plateId: '2.0' }))).rejects.toThrow(
			ThreeMfError
		);
	});
});

describe('numbers from the file are clamped, never an error', () => {
	const sliced = (
		...plates: { prediction: number; weight?: number; filaments?: Record<number, number> }[]
	) =>
		parseThreeMfBytes(
			makeProjectThreeMf({
				sliced: true,
				plates: plates.map((p) => ({ ...p, objects: [{ name: 'Part' }] }))
			})
		);
	const DAY30 = 30 * 86400;

	it('keeps seconds from 1 to 30 days and drops the rest', async () => {
		const s = await sliced(
			{ prediction: 3600.4 },
			{ prediction: DAY30 },
			{ prediction: DAY30 + 1 },
			{ prediction: 1e12 },
			{ prediction: -5 },
			{ prediction: 0.4 },
			{ prediction: NaN },
			{ prediction: Infinity },
			{ prediction: Number.MAX_VALUE * 2 }
		);
		expect(s.plates.map((p) => p.estSeconds)).toEqual([
			3600,
			DAY30,
			null,
			null,
			null,
			null,
			null,
			null,
			null
		]);
	});

	it('keeps grams from 0 to 100 kg and drops the rest, per plate and per filament', async () => {
		const s = await sliced(
			{ prediction: 60, weight: 100000, filaments: { 1: 100000 } },
			{ prediction: 60, weight: 100000.01, filaments: { 1: 100000.01, 2: 12.5 } },
			{ prediction: 60, weight: -3, filaments: { 1: -3, 2: 7 } },
			{ prediction: 60, weight: NaN, filaments: { 1: Infinity } },
			{ prediction: 60, weight: 1e300, filaments: { 1: Number.MAX_VALUE * 2 } },
			{ prediction: 60, weight: 0 }
		);
		expect(s.plates[0]).toMatchObject({ grams: 100000, filamentGrams: { '1': 100000 } });
		// a plate total over the cap falls back to what its in-range filaments add up to
		expect(s.plates[1]).toMatchObject({ grams: 12.5, filamentGrams: { '2': 12.5 } });
		expect(s.plates[2]).toMatchObject({ grams: 7, filamentGrams: { '2': 7 } });
		expect(s.plates[3]).toMatchObject({ grams: null, filamentGrams: {} });
		expect(s.plates[4]).toMatchObject({ grams: null, filamentGrams: {} });
		expect(s.plates[5].grams).toBe(0);
	});

	it('a file whose numbers are all out of range parses and is not sliced', async () => {
		const s = await sliced({ prediction: -1, weight: -1, filaments: { 1: -1 } });
		expect(s.sliced).toBe(false);
		expect(s.plates[0]).toMatchObject({ estSeconds: null, grams: null });
	});
});

describe('every text of a summary is clean', () => {
	// raw NUL, a lone surrogate (as an entity, the way a file writes it), bidi override and isolate, a tag character
	const BAD = '\u0000A&#xD83D;B&#x202E;C&#x2066;D&#xE0041;E';
	const RAW = '\u0000A\ud83dB‮C⁦D\u{e0041}E';
	const CLEAN = 'A B C D E';

	/** Every string in the value, keys included. */
	const strings = (v: unknown, out: string[] = []): string[] => {
		if (typeof v === 'string') out.push(v);
		else if (Array.isArray(v)) for (const x of v) strings(x, out);
		else if (v && typeof v === 'object')
			for (const [k, x] of Object.entries(v)) {
				out.push(k);
				strings(x, out);
			}
		return out;
	};
	/** The file with a text replaced in its XML configs (ids and values the fixture cannot set itself). */
	const tamper = (bytes: Uint8Array, edit: (name: string, text: string) => string) => {
		const files = unzipSync(bytes);
		for (const [name, data] of Object.entries(files))
			if (/\.config$/.test(name)) files[name] = strToU8(edit(name, strFromU8(data)));
		return zipSync(files);
	};

	it('plate, object, filament, printer and app names come out clean and well formed', async () => {
		const bytes = makeProjectThreeMf({
			sliced: true,
			app: `Slicer${BAD}`,
			// the project settings are JSON: the characters are written as they are, not as entities
			printerModel: `Printer${RAW}`,
			filamentTypes: [`PETG${RAW}`],
			filamentIds: [`Brand ${RAW} PETG@x`],
			plates: [
				{
					name: `Plate${BAD}`,
					prediction: 60,
					weight: 5,
					filaments: { 1: 5 },
					objects: [{ name: `Obj${BAD}` }]
				}
			]
		});
		const s = await parseThreeMfBytes(bytes);
		const all = strings(s);
		for (const t of all) {
			expect(t === t.toWellFormed()).toBe(true);
			expect(t).not.toContain('\u0000');
			expect(t).not.toMatch(/[‮⁦\u{e0041}]/u);
		}
		// what is stored of a summary survives JSON unchanged (the thumbnails are not part of it)
		const stored = toStoredSummary(s);
		expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
		expect(JSON.stringify(stored)).not.toContain('\\u0000');
		expect(s.plates[0].name).toBe(
			`Plate${CLEAN}`.replace('Plate', 'Plate ').replace('  ', ' ').trim()
		);
		expect(s.plates[0].objects[0].name).toBe(`Obj ${CLEAN}`);
		expect(s.printer).toBe(`Printer ${CLEAN}`);
		expect(s.app).toBe(`Slicer ${CLEAN}`);
		expect(s.filaments[0].type).toBe(`PETG ${CLEAN}`);
		expect(s.filaments[0].name).toBe(`Brand ${CLEAN} PETG`);
	});

	it('ordinary printer, app and filament values are unchanged byte for byte', async () => {
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				sliced: true,
				app: 'ElegooSlicer-1.0.0',
				printerModel: 'Elegoo Centauri Carbon',
				filamentTypes: ['PETG'],
				filamentIds: ['Generic PETG @Elegoo'],
				plates: [{ name: 'P', prediction: 60, weight: 5, objects: [{ name: 'Part' }] }]
			})
		);
		expect(s.app).toBe('ElegooSlicer-1.0.0');
		expect(s.printer).toBe('Elegoo Centauri Carbon');
		expect(s.filaments[0]).toMatchObject({ type: 'PETG', name: 'Generic PETG' });
	});

	it('object ids are cleaned and stay unique on the plate; real ids are unchanged', async () => {
		const plain = await parseThreeMfBytes(
			makeProjectThreeMf({
				plates: [{ name: 'P', objects: [{ name: 'One' }, { name: 'Two' }] }]
			})
		);
		const realIds = plain.plates[0].objects.map((o) => o.id);
		expect(realIds).toEqual(['2', '3']);
		const bytes = tamper(
			makeProjectThreeMf({ plates: [{ name: 'P', objects: [{ name: 'One' }, { name: 'Two' }] }] }),
			(_n, t) =>
				t
					.replace(/(<object id=")2(")/g, '$1a&#x200B;&#xD83D;$2')
					.replace(/(key="object_id" value=")2(")/g, '$1a&#x200B;&#xD83D;$2')
					.replace(/(<object id=")3(")/g, '$1a$2')
					.replace(/(key="object_id" value=")3(")/g, '$1a$2')
		);
		const s = await parseThreeMfBytes(bytes);
		const ids = s.plates[0].objects.map((o) => o.id);
		expect(ids).toEqual(['a', 'a~2']);
		expect(new Set(ids).size).toBe(ids.length);
		for (const t of strings(s)) expect(t === t.toWellFormed()).toBe(true);
	});

	it('a filament id that is not a slot number is skipped', async () => {
		const bytes = tamper(
			makeProjectThreeMf({
				sliced: true,
				plates: [
					{
						name: 'P',
						prediction: 60,
						weight: 9,
						filaments: { 1: 4, 2: 5 },
						objects: [{ name: 'X' }]
					}
				]
			}),
			(_n, t) => t.replace(/(<filament id=")2(")/, '$1__proto__$2')
		);
		const s = await parseThreeMfBytes(bytes);
		expect(s.plates[0].filamentGrams).toEqual({ '1': 4 });
		expect(Object.getPrototypeOf(s.plates[0].filamentGrams)).toBe(Object.prototype);
	});

	it('zip entry names quoted in an error are cleaned', async () => {
		// only the reader's own entry names can be quoted (others are never read), so this checks the
		// quoted form and that a library message with control characters is cleaned too
		const err = await parseThreeMfBytes(
			makeProjectThreeMf({ plates: [{ name: 'P', objects: [{ name: 'X' }] }] }),
			{ maxConfigBytes: 10 }
		).then(
			() => new Error('parsed'),
			(e: Error) => e
		);
		expect(err.message).toMatch(/^Metadata\/\S+ is too large to read$/);
		expect(err.message).not.toContain('‮');
		expect(err.message).not.toContain('\u0000');
	});
});

describe('object and filament names from the file', () => {
	const RLO = String.fromCodePoint(0x202e);

	it('keeps ordinary names byte for byte', async () => {
		const names = [
			'3DTMT A1 HANDLE LEFT REV A.STEP',
			'WING_LEFT_REV_B',
			'Part (x4) [v2] - "final" & more',
			'Ünïcode naïve 部品',
			'a'.repeat(120)
		];
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				filamentTypes: ['PETG'],
				plates: [{ name: 'P', objects: names.map((name) => ({ name })) }]
			})
		);
		expect(s.plates[0].objects.map((o) => o.name)).toEqual(names);
	});

	it('cleans control characters, collapses spaces and caps at 120', async () => {
		const s = await parseThreeMfBytes(
			makeProjectThreeMf({
				plates: [
					{
						name: 'P',
						objects: [
							{ name: `${RLO}Bad${'\u0000'}  name` },
							{ name: 'z'.repeat(300) },
							{ name: RLO }
						]
					}
				]
			})
		);
		const names = s.plates[0].objects.map((o) => o.name);
		expect(names[0]).toBe('Bad name');
		expect(names[1]).toBe('z'.repeat(120));
		expect(names[2]).toMatch(/^Object /);
	});

	it('a sliced file still gets its matches and its measured objects', async () => {
		const { matchObject } = await import('#lib/domain/plates-match.ts');
		const { makeView } = await import('#lib/domain/fixtures.ts');
		const { syntheticGcode, withEntries } = await import('./gcode-fixtures');
		const { attachGcodeObjectStats } = await import('./gcode-stats');
		const { mkdtempSync, writeFileSync } = await import('node:fs');
		const { tmpdir } = await import('node:os');
		const { join } = await import('node:path');
		const names = ['3DTMT A1 HANDLE LEFT REV A.STEP', '3DTMT A1 HANDLE RIGHT REV A.STEP'];
		const base = makeProjectThreeMf({
			sliced: true,
			filamentTypes: ['PETG'],
			plates: [
				{
					name: 'HANDLES',
					prediction: 7200,
					weight: 60,
					filaments: { 1: 60 },
					objects: names.map((name) => ({ name }))
				}
			]
		});
		const zip = withEntries(base, {
			'Metadata/plate_1.gcode': {
				data: new TextEncoder().encode(
					syntheticGcode({
						// the slicer writes the object names into G-code with underscores for spaces
						objects: names.map((n) => n.replace(/ /g, '_')),
						layers: 20
					})
				),
				level: 0
			}
		});
		const path = join(mkdtempSync(join(tmpdir(), 'tmt-names-')), 'f.3mf');
		writeFileSync(path, zip);
		const s = await parseThreeMfBytes(zip);
		await attachGcodeObjectStats(path, s);
		// the cleaned names are the file's own, the matcher takes them, and every object has its measurement
		expect(s.plates[0].objects.map((o) => o.name)).toEqual(names);
		expect(s.plates[0].objects.map((o) => matchObject(o.name, makeView().allParts).slug)).toEqual([
			'handle-left',
			'handle-right'
		]);
		// the print template pairs them by the letters and digits of the name (`norm` in part-profile.ts)
		const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
		expect(s.plates[0].exact?.map((e) => norm(e.name))).toEqual(names.map(norm));
		expect(s.plates[0].exact?.every((e) => e.seconds > 0)).toBe(true);
	});
});
