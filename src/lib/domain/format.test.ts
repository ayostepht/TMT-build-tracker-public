import { describe, expect, it } from 'vitest';
import { clockTime, parseSlicerTime, sanePrintSeconds, weekdayShort } from './format.ts';

describe('parseSlicerTime', () => {
	it('reads the ways people type a slicer time', () => {
		const t = 14 * 3600 + 20 * 60;
		for (const s of ['14h20m', '14h 20m', '14h 20', '14h20', '14:20', ' 14H 20M ', '14 hours 20'])
			expect(parseSlicerTime(s), s).toBe(t);
		expect(parseSlicerTime('14.3')).toBe(51480);
		expect(parseSlicerTime('14')).toBe(14 * 3600);
		expect(parseSlicerTime('90m')).toBe(5400);
		expect(parseSlicerTime('1d 2h')).toBe(26 * 3600);
	});
	it('rejects empty, zero and nonsense', () => {
		for (const s of ['', '  ', 'abc', '0', '0h 0m', '-3']) expect(parseSlicerTime(s), s).toBeNull();
	});
});

describe('sanePrintSeconds', () => {
	it('sums sane values', () => {
		expect(sanePrintSeconds(2760, 4440)).toBe(7200);
		expect(sanePrintSeconds(0, 60.4)).toBe(60);
	});
	it('rejects negative, non-finite, non-number, zero and over 30 days', () => {
		expect(sanePrintSeconds(-5e9, 5e9 + 3600)).toBeNull();
		expect(sanePrintSeconds(-1, 100)).toBeNull();
		expect(sanePrintSeconds(100, -1)).toBeNull();
		expect(sanePrintSeconds(NaN, 10)).toBeNull();
		expect(sanePrintSeconds(Infinity, 10)).toBeNull();
		expect(sanePrintSeconds('5', 10)).toBeNull();
		expect(sanePrintSeconds(undefined, 10)).toBeNull();
		expect(sanePrintSeconds(0, 0)).toBeNull();
		expect(sanePrintSeconds(2_592_000, 0)).toBe(2_592_000);
		expect(sanePrintSeconds(2_592_000, 1)).toBeNull();
	});
});

describe('clockTime', () => {
	const at = Date.parse('2026-12-12T01:10:00Z');
	it('follows the locale and zone it is given', () => {
		expect(clockTime(at, { locale: 'en-US', timeZone: 'UTC' })).toBe('1:10 AM');
		expect(clockTime(at, { locale: 'en-US', timeZone: 'America/Chicago' })).toBe('7:10 PM');
		expect(clockTime(at, { locale: 'en-GB', timeZone: 'UTC' })).toBe('1:10');
		expect(clockTime(at + 12 * 3600_000, { locale: 'en-US', timeZone: 'UTC' })).toBe('1:10 PM');
	});
});

describe('weekdayShort', () => {
	const at = Date.parse('2026-12-12T01:10:00Z'); // Saturday in UTC, Friday evening in Chicago
	it('follows the locale and zone it is given', () => {
		expect(weekdayShort(at, { locale: 'en-US', timeZone: 'UTC' })).toBe('Sat');
		expect(weekdayShort(at, { locale: 'en-US', timeZone: 'America/Chicago' })).toBe('Fri');
		expect(weekdayShort(at, { locale: 'de-DE', timeZone: 'UTC' })).toBe('Sa');
		expect(weekdayShort(at, { locale: 'de-DE', timeZone: 'America/Chicago' })).toBe('Fr');
	});
});
