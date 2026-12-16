import { describe, expect, it } from 'vitest';
import type { PlanLane, PlanRow } from '../domain/planner.ts';
import type { PrinterSchedule } from '../domain/schedule-windows.ts';
import {
	MIN_BLOCK_PX,
	dayRows,
	laneTags,
	axisTicks,
	blockAria,
	blockLabel,
	buildTimeline,
	dayStart,
	defaultZoom,
	idleSpans,
	inkOn,
	outSpans,
	place,
	plateColour,
	pxPerHour,
	shortName,
	timelineRange,
	xOf,
	type TlBlock
} from './plan-timeline.ts';

const TZ = 'UTC';
const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 8, 18, 0); // Tue 8 Dec 18:00
const row = (plate: number, start: number, end: number, extra: Partial<PlanRow> = {}): PlanRow => ({
	unitKey: `${plate}:1`,
	plate,
	label: `Wheel ${plate}`,
	printerId: 'a',
	start,
	end,
	freeAt: end + 600_000,
	reason: '',
	approx: false,
	...extra
});
const view = {
	plates: [
		{ number: 1, parts: ['x', 'y'], filamentGrams: { primary: 90, accent: 10 } },
		{ number: 2, parts: ['x', 'y', 'z'], filamentGrams: {} },
		{ number: 3, parts: [], filamentGrams: {} }
	],
	parts: [
		{ slug: 'x', role: 'accent' },
		{ slug: 'y', role: 'accent' },
		{ slug: 'z', role: 'primary' }
	],
	filaments: [
		{ key: 'primary', hex: '#112233', tpu: false },
		{ key: 'accent', hex: '#445566', tpu: true }
	]
} as never;

describe('plateColour', () => {
	it('takes the role with the most grams, else the most-used role of its parts', () => {
		expect(plateColour(view, 1)).toEqual({ hex: '#112233', tpu: false });
		expect(plateColour(view, 2)).toEqual({ hex: '#445566', tpu: true });
		expect(plateColour(view, 3)).toEqual({ hex: null, tpu: false });
		expect(plateColour(view, 99)).toEqual({ hex: null, tpu: false });
	});
});

describe('scale and layout', () => {
	it('maps time to pixels and keeps a minimum width', () => {
		expect(xOf(NOW + 2 * H, NOW, 10)).toBe(20);
		expect(place(NOW, NOW + 3 * H, NOW, 10)).toEqual({ left: 0, width: 30 });
		expect(place(NOW, NOW + 60_000, NOW, 10).width).toBe(MIN_BLOCK_PX);
	});
	it('fits the whole build to the width, and uses fixed scales otherwise', () => {
		expect(pxPerHour('day', NOW, NOW + 100 * H, 1000)).toBe(44);
		expect(pxPerHour('week', NOW, NOW + 100 * H, 1000)).toBe(7);
		expect(pxPerHour('build', NOW, NOW + 100 * H, 1000)).toBe(10);
		expect(pxPerHour('build', NOW, NOW + 1e6 * H, 10)).toBe(0.2);
	});
	it('ranges from the top of this hour to the end of the last block day, at least a day', () => {
		const lane = { blocks: [{ end: Date.UTC(2026, 11, 10, 3, 0) }] } as never;
		const r = timelineRange(NOW, [lane], TZ);
		expect(r.from).toBe(NOW);
		expect(r.to).toBe(Date.UTC(2026, 11, 11, 0, 0));
		expect(timelineRange(NOW, [], TZ).to - NOW).toBeGreaterThanOrEqual(24 * H);
	});
	it('picks Whole build for short builds and Week for long ones', () => {
		expect(defaultZoom(NOW, NOW + 5 * 86400_000)).toBe('build');
		expect(defaultZoom(NOW, NOW + 30 * 86400_000)).toBe('week');
	});
	it('names the day boundaries in the viewer zone', () => {
		expect(dayStart(NOW, TZ)).toBe(Date.UTC(2026, 11, 8));
		expect(dayStart(NOW, 'America/Chicago')).toBe(Date.UTC(2026, 11, 8, 6));
	});
});

describe('axis ticks', () => {
	it('words the axis in the locale it is given and keeps the old wording without one', () => {
		const to = NOW + 8 * 86400_000;
		const de = axisTicks(NOW, to, 'build', TZ, 1, 'de-DE');
		expect(de.filter((t) => t.label).map((t) => t.label)).toEqual([
			'Di., 8. Dez.',
			'Mo., 14. Dez.'
		]);
		const none = axisTicks(NOW, to, 'build', TZ, 1);
		expect(none.filter((t) => t.label).map((t) => t.label)).toEqual(['Tue 8 Dec', 'Mon 14 Dec']);
	});
	it('day zoom has 3-hour ticks, week zoom day labels, the whole build Mondays', () => {
		const to = NOW + 8 * 86400_000;
		const day = axisTicks(NOW, NOW + 2 * 86400_000, 'day', TZ, 44);
		expect(day.some((t) => t.label === '21' && !t.major)).toBe(true);
		const week = axisTicks(NOW, to, 'week', TZ, 7);
		expect(week.filter((t) => t.major).length).toBeGreaterThanOrEqual(2); // the start and Monday
		expect(week.some((t) => /Wed/.test(t.label))).toBe(true);
		const build = axisTicks(NOW, to, 'build', TZ, 1);
		expect(build.filter((t) => t.label).map((t) => t.label)).toEqual(['Tue 8 Dec', 'Mon 14 Dec']);
	});
});

describe('labels', () => {
	const b = (extra: Partial<TlBlock> = {}) =>
		({ kind: 'plan', plate: 23, name: 'Tires', ...extra }) as TlBlock;
	it('shrinks with the width', () => {
		expect(blockLabel(b(), 200)).toBe('Plate 23 · Tires');
		expect(blockLabel(b(), 100)).toBe('Plate 23');
		expect(blockLabel(b(), 30)).toBe('23');
		expect(blockLabel(b(), 10)).toBe('');
		expect(blockLabel(b({ kind: 'run', name: 'Plate 4' }), 120)).toBe('Printing · Plate 4');
		expect(shortName('Plate 23 · Tires')).toBe('Tires');
		expect(shortName('Wheel Mount Left')).toBe('Wheel Mount Left');
	});
	it('writes the whole sentence for assistive tech', () => {
		const text = blockAria(
			{
				...b({ pinned: true, start: NOW, end: NOW + 3 * H }),
				id: 'x',
				printerId: 'a',
				hex: null,
				tpu: false
			} as TlBlock,
			'Alpha',
			NOW,
			TZ
		);
		expect(text).toContain('Plate 23 Tires on Alpha');
		expect(text).toContain('pinned');
		const hand = blockAria(
			{
				...b({ pinned: true, manual: true, prefer: ['TPU'], start: NOW, end: NOW + H })
			} as TlBlock,
			'Alpha',
			NOW,
			TZ
		);
		expect(hand).toContain('moved by hand');
		expect(hand).toContain('preferred here for TPU');
		const other = blockAria(
			{ ...b({ kind: 'other', buildName: 'Second chair', start: NOW, end: NOW + H }) } as TlBlock,
			'Alpha',
			NOW,
			TZ
		);
		expect(other).toContain('planned for Second chair');
	});
});

describe('bands, idle and out days', () => {
	it('shades the gap between a print ending (plus changeover) and the next start', () => {
		const rows = [row(1, NOW, NOW + 2 * H), row(2, NOW + 6 * H, NOW + 8 * H)];
		const idle = idleSpans(
			rows.map((r) => ({ start: r.start, end: r.end, row: r })),
			NOW
		);
		expect(idle).toEqual([[NOW + 2 * H + 600_000, NOW + 6 * H]]);
		// nothing before the first block that is under the minimum, and a running block frees at its end
		expect(idleSpans([{ start: NOW, end: NOW + H }], NOW)).toEqual([]);
		expect(
			idleSpans(
				[
					{ start: NOW, end: NOW + H },
					{ start: NOW + 3 * H, end: NOW + 4 * H }
				],
				NOW
			)
		).toEqual([[NOW + H, NOW + 3 * H]]);
	});
	it('turns away days into spans', () => {
		const s: PrinterSchedule = {
			tz: TZ,
			windows: [],
			overrides: [
				{ date: '2026-12-10', windows: [] },
				{ date: '2026-12-11', windows: [{ start: '09:00', end: '10:00' }] }
			]
		};
		expect(outSpans(s, NOW, NOW + 10 * 86400_000)).toEqual([
			[Date.UTC(2026, 11, 10), Date.UTC(2026, 11, 11)]
		]);
		expect(outSpans(null, NOW, NOW + 86400_000)).toEqual([]);
	});
});

describe('buildTimeline', () => {
	const lanes: PlanLane[] = [
		{
			printerId: 'a',
			name: 'Alpha',
			rows: [
				row(1, NOW + H, NOW + 4 * H),
				row(2, NOW + 8 * H, NOW + 9 * H, { buildId: 'o', buildName: 'Other chair' })
			]
		},
		{ printerId: 'b', name: 'Bravo', rows: [] }
	];
	const tl = buildTimeline({
		lanes,
		printers: [
			{ id: 'a', name: 'Alpha', attend: [[NOW, NOW + 2 * H]], busyUntil: NOW + H / 2 },
			{ id: 'b', name: 'Bravo', attend: [], busyUntil: null }
		],
		schedules: {},
		running: { a: { plate: 3, progress: 40 } },
		view,
		pinned: (r) => r.plate === 1,
		now: NOW,
		tz: TZ
	});
	it('makes a running block, own blocks with a colour and other builds grey', () => {
		expect(tl).toHaveLength(2);
		const [run, mine, other] = tl[0].blocks;
		expect(run).toMatchObject({ kind: 'run', plate: 3, progress: 40, start: NOW });
		expect(mine).toMatchObject({ kind: 'plan', hex: '#112233', pinned: true, name: 'Wheel 1' });
		expect(other).toMatchObject({
			kind: 'other',
			hex: null,
			buildName: 'Other chair',
			pinned: false
		});
		expect(tl[1].always).toBe(true);
		expect(tl[0].always).toBe(false);
		expect(tl[0].idle.length).toBeGreaterThan(0);
	});
	it('splits a print across days: one row per day, chevrons at the cut ends', () => {
		const long = row(1, Date.UTC(2026, 11, 8, 22, 0), Date.UTC(2026, 11, 10, 3, 0));
		const t = buildTimeline({
			lanes: [{ printerId: 'a', name: 'Alpha', rows: [long] }],
			printers: [{ id: 'a', name: 'Alpha', attend: [], busyUntil: null }],
			schedules: {},
			running: {},
			view,
			pinned: () => false,
			now: NOW,
			tz: TZ
		});
		const range = timelineRange(NOW, t, TZ);
		const days = dayRows(t, range.from, range.to, TZ, NOW);
		expect(days.map((d) => d.label)).toEqual(['Today', 'Tomorrow', 'Thu 10 Dec']);
		const [d1, d2, d3] = days.map((d) => d.lanes[0].pieces[0]);
		expect(d1).toMatchObject({ contToNext: true, contFromPrev: false });
		expect(d2).toMatchObject({ contToNext: true, contFromPrev: true, a: 0, w: 100 });
		expect(d3).toMatchObject({ contToNext: false, contFromPrev: true, a: 0 });
		// the three pieces add up to the print's length (29 h)
		const sum = [d1, d2, d3].reduce((n, p) => n + (p.w / 100) * 24, 0);
		expect(sum).toBeCloseTo(29, 5);
		for (const p of [d1, d2, d3]) expect(p.a + p.w).toBeLessThanOrEqual(100.0001);
		expect(days[0].nowAt).not.toBeNull();
		expect(days[1].nowAt).toBeNull();
	});
	it('shows at most six lanes per day row and tags them uniquely', () => {
		const lane = (i: number) => ({
			printerId: `p${i}`,
			name: i < 2 ? `Alpha ${i}` : `Printer ${i}`,
			blocks: [],
			attend: [],
			always: true,
			out: [],
			idle: []
		});
		const lanes = Array.from({ length: 8 }, (_, i) => lane(i));
		const days = dayRows(lanes, NOW, NOW + 3600_000, TZ, NOW);
		expect(days[0].lanes).toHaveLength(6);
		expect(new Set(days[0].lanes.map((l) => l.tag)).size).toBe(6);
	});
});

describe('laneTags', () => {
	it('uses the shortest prefix that tells printers apart', () => {
		expect(laneTags(['Alpha', 'Bravo', 'Charlie'])).toEqual(['A', 'B', 'C']);
		expect(laneTags(['Bambu 1', 'Bambu 2', 'Prusa'])).toEqual(['B1', 'B2', 'P']);
	});
});

describe('inkOn', () => {
	it('picks dark ink on light colours and light ink on dark ones', () => {
		expect(inkOn('#ffffff')).toBe('dark');
		expect(inkOn('#f2d400')).toBe('dark');
		expect(inkOn('#112233')).toBe('light');
		expect(inkOn('#1a6fb5')).toBe('light');
		expect(inkOn(null)).toBe('dark');
	});
});
