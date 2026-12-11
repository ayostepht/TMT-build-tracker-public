import { describe, expect, it } from 'vitest';
import {
	addDays,
	blockSpan,
	blocksForDate,
	buildDay,
	checkDayWindows,
	clampWeek,
	dayAria,
	dayLabel,
	daySummary,
	fmtMin,
	hasAnyHours,
	hoursSummary,
	usualDiffers,
	usualSource,
	mondayOf,
	scaleFor,
	seedWindows,
	skippedLine,
	ticks,
	weekDates,
	weekLabel,
	type CalPrinter
} from './plan-calendar.ts';
import type { PrinterSchedule } from '../domain/schedule-windows.ts';

const TZ = 'America/Chicago';
// Thu 2026-12-10 12:00 Chicago
const NOW = Date.UTC(2026, 11, 10, 18, 0);
const weekdays: PrinterSchedule = {
	tz: TZ,
	windows: [{ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' }]
};
const printer = (id: string, schedule: PrinterSchedule | null): CalPrinter => ({
	id,
	name: id,
	schedule
});

describe('dates', () => {
	it('finds the Monday and labels days', () => {
		expect(mondayOf('2026-12-10')).toBe('2026-12-07');
		expect(mondayOf('2026-12-13')).toBe('2026-12-07'); // Sunday belongs to the week before
		expect(mondayOf('2026-12-07')).toBe('2026-12-07');
		expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
		expect(dayLabel('2026-12-10')).toBe('Thu 10 Dec');
		expect(weekLabel('2026-12-07')).toBe('7 Dec – 13 Dec');
	});
	it('lists the week of now in the viewer zone and clamps the offset', () => {
		const w = weekDates(0, NOW, TZ);
		expect(w[0]).toBe('2026-12-07');
		expect(w[6]).toBe('2026-12-13');
		expect(weekDates(1, NOW, TZ)[0]).toBe('2026-12-14');
		expect(weekDates(-3, NOW, TZ)[0]).toBe('2026-12-07');
		expect(weekDates(99, NOW, TZ)[0]).toBe('2027-02-01');
		expect(clampWeek(9)).toBe(8);
		// late Sunday evening in Chicago is already Monday in UTC: the zone decides the week
		const sun = Date.UTC(2026, 11, 14, 3, 0); // Sun 13 Dec 21:00 Chicago
		expect(weekDates(0, sun, TZ)[0]).toBe('2026-12-07');
		expect(weekDates(0, sun, 'UTC')[0]).toBe('2026-12-14');
	});
	it('formats minutes', () => {
		expect(fmtMin(0)).toBe('00:00');
		expect(fmtMin(1065)).toBe('17:45');
		expect(fmtMin(1440)).toBe('24:00');
	});
});

describe('availability', () => {
	it('expands weekly hours for a date', () => {
		expect(blocksForDate(weekdays, '2026-12-10', TZ)).toEqual([{ start: 1080, end: 1320 }]);
		expect(blocksForDate(weekdays, '2026-12-12', TZ)).toEqual([]); // Saturday
	});
	it('converts to the viewer zone', () => {
		// the printer is on New York time, the viewer on Chicago: 18:00 NY is 17:00 Chicago
		const ny: PrinterSchedule = { ...weekdays, tz: 'America/New_York' };
		expect(blocksForDate(ny, '2026-12-10', TZ)).toEqual([{ start: 1020, end: 1260 }]);
	});
	it('cuts a cross-midnight window at the day and continues it on the next', () => {
		const night: PrinterSchedule = {
			tz: TZ,
			windows: [{ days: [3], start: '22:00', end: '06:00' }]
		};
		expect(blocksForDate(night, '2026-12-09', TZ)).toEqual([{ start: 1320, end: 1440 }]);
		expect(blocksForDate(night, '2026-12-10', TZ)).toEqual([{ start: 0, end: 360 }]);
	});
	it('uses an override instead of the weekly hours; [] is out', () => {
		const s: PrinterSchedule = {
			...weekdays,
			overrides: [
				{ date: '2026-12-10', windows: [] },
				{ date: '2026-12-11', windows: [{ start: '09:00', end: '12:00' }] }
			]
		};
		expect(blocksForDate(s, '2026-12-10', TZ)).toEqual([]);
		expect(blocksForDate(s, '2026-12-11', TZ)).toEqual([{ start: 540, end: 720 }]);
	});
	it('merges printers and flags days that differ, changed and out', () => {
		const a = printer('a', weekdays);
		const b = printer('b', {
			tz: TZ,
			windows: [{ days: [1, 2, 3, 4, 5], start: '20:00', end: '23:00' }]
		});
		const d = buildDay([a, b], '2026-12-10', TZ, '2026-12-08');
		expect(d.blocks).toEqual([{ start: 1080, end: 1380 }]);
		expect(d.differs).toBe(true);
		expect(d.changed).toBe(false);
		expect(daySummary(d)).toBe('18:00–23:00');

		const same = buildDay([a, printer('c', weekdays)], '2026-12-10', TZ, '2026-12-08');
		expect(same.differs).toBe(false);

		const away = printer('a', { ...weekdays, overrides: [{ date: '2026-12-10', windows: [] }] });
		const one = buildDay([away], '2026-12-10', TZ, '2026-12-08');
		expect(one.out).toBe(true);
		expect(one.changed).toBe(true);
		expect(dayAria(one)).toBe('Thu 10 Dec, out');
		const mixed = buildDay([away, b], '2026-12-10', TZ, '2026-12-08');
		expect(mixed.out).toBe(false);
		expect(mixed.differs).toBe(true);
	});
	it('ignores printers without hours and reports when none has any', () => {
		const none = printer('n', null);
		expect(hasAnyHours([none])).toBe(false);
		expect(hasAnyHours([none, printer('a', weekdays)])).toBe(true);
		const d = buildDay([none, printer('a', weekdays)], '2026-12-10', TZ, '2026-12-08');
		expect(d.differs).toBe(false);
		expect(d.blocks).toEqual([{ start: 1080, end: 1320 }]);
	});
	it('names the day for screen readers', () => {
		const s: PrinterSchedule = {
			...weekdays,
			overrides: [{ date: '2026-12-10', windows: [{ start: '18:00', end: '22:00' }] }]
		};
		const d = buildDay([printer('a', s)], '2026-12-10', TZ, '2026-12-08');
		expect(dayAria(d)).toBe('Thu 10 Dec, 18:00–22:00, changed');
		const sat = buildDay([printer('a', s)], '2026-12-12', TZ, '2026-12-08');
		expect(dayAria(sat)).toBe('Sat 12 Dec, No hours');
		const past = buildDay([printer('a', s)], '2026-12-07', TZ, '2026-12-08');
		expect(past.past).toBe(true);
		expect(dayAria(past)).toContain('past');
		expect(buildDay([printer('a', s)], '2026-12-08', TZ, '2026-12-08').today).toBe(true);
	});
});

describe('scale', () => {
	it('is 6 to 24 and widens for blocks outside', () => {
		expect(scaleFor([{ blocks: [{ start: 1080, end: 1320 }] }])).toEqual({ from: 6, to: 24 });
		expect(scaleFor([{ blocks: [{ start: 0, end: 360 }] }])).toEqual({ from: 0, to: 24 });
		expect(scaleFor([{ blocks: [{ start: 270, end: 600 }] }])).toEqual({ from: 4, to: 24 });
		expect(scaleFor([])).toEqual({ from: 6, to: 24 });
	});
	it('places blocks in percent and ticks every 3 hours', () => {
		const sc = { from: 6, to: 24 };
		const s = blockSpan({ start: 1080, end: 1320 }, sc);
		expect(s.a).toBeCloseTo(66.67, 1);
		expect(s.w).toBeCloseTo(22.22, 1);
		expect(blockSpan({ start: 0, end: 120 }, sc)).toEqual({ a: 0, w: 0 });
		expect(ticks(sc).map((t) => t.h)).toEqual([6, 9, 12, 15, 18, 21, 24]);
		expect(ticks(sc)[0].at).toBe(0);
		expect(ticks(sc)[6].at).toBe(100);
	});
});

describe('editing', () => {
	it('seeds from the first printer with hours: its override, else the weekly windows', () => {
		const s: PrinterSchedule = {
			tz: TZ,
			windows: [
				{ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' },
				{ days: [3], start: '07:00', end: '08:00' }
			],
			overrides: [{ date: '2026-12-11', windows: [{ start: '10:00', end: '11:00' }] }]
		};
		const ps = [printer('x', null), printer('a', s)];
		expect(seedWindows(ps, '2026-12-09')).toEqual([
			{ start: '07:00', end: '08:00' },
			{ start: '18:00', end: '22:00' }
		]);
		expect(seedWindows(ps, '2026-12-11')).toEqual([{ start: '10:00', end: '11:00' }]);
		expect(seedWindows(ps, '2026-12-12')).toEqual([]);
		expect(seedWindows(ps, '2026-12-11', true)).toEqual([{ start: '18:00', end: '22:00' }]);
		expect(seedWindows([printer('x', null)], '2026-12-10')).toEqual([]);
	});
	it('checks typed hours', () => {
		expect(checkDayWindows([]).ok).toBe(false);
		expect(checkDayWindows([{ start: '', end: '10:00' }])).toEqual({
			ok: false,
			error: 'Fill in both times.'
		});
		expect(checkDayWindows([{ start: '10:00', end: '10:00' }]).ok).toBe(false);
		const r = checkDayWindows([
			{ start: '18:00', end: '22:00' },
			{ start: '07:00', end: '08:00' }
		]);
		expect(r.ok && r.windows[0].start).toBe('07:00');
		const seven = Array.from({ length: 7 }, (_, i) => ({
			start: `0${i}:00`,
			end: `0${i}:30`
		}));
		expect(checkDayWindows(seven).ok).toBe(false);
	});
	it('words the skipped line', () => {
		const ps = [printer('a', null), printer('b', null)];
		expect(skippedLine([], ps)).toBe('');
		expect(skippedLine(['b'], ps)).toContain('Not changed for b');
	});
});

describe('always available and the summary', () => {
	it('marks every day always available when no printer has hours', () => {
		const d = buildDay([printer('n', null)], '2026-12-10', TZ, '2026-12-08');
		expect(d.always).toBe(true);
		expect(daySummary(d)).toBe('Always available');
		expect(dayAria(d)).toBe('Thu 10 Dec, always available');
		expect(buildDay([printer('a', weekdays)], '2026-12-10', TZ, '2026-12-08').always).toBe(false);
	});
	it('reads the button summary', () => {
		expect(hoursSummary([printer('n', null)], NOW, TZ)).toBe('Not set: always available');
		const s: PrinterSchedule = {
			...weekdays,
			overrides: [
				{ date: '2026-12-11', windows: [] },
				{ date: '2026-12-12', windows: [{ start: '09:00', end: '10:00' }] },
				{ date: '2026-12-08', windows: [] } // past: not counted
			]
		};
		expect(hoursSummary([printer('a', s)], NOW, TZ, 2)).toBe(
			'Weekdays 18:00–22:00 · 1 day off this week · 1 day changed this week · 2 builds'
		);
		expect(hoursSummary([printer('a', weekdays)], NOW, TZ)).toBe('Weekdays 18:00–22:00');
	});
	it('finds the usual-hours source and whether printers differ', () => {
		const a = printer('a', null);
		const b = printer('b', weekdays);
		expect(usualSource([a, b])).toBe(weekdays);
		expect(usualSource([a])).toBeNull();
		expect(usualDiffers([a, b])).toBe(true);
		expect(usualDiffers([b, printer('c', { ...weekdays })])).toBe(false);
		expect(usualDiffers([b])).toBe(false);
	});
});
