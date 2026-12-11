import { describe, expect, it } from 'vitest';
import { daysLabel, summarizeSchedule } from './schedule-summary.ts';

describe('schedule summary', () => {
	it('names common day sets', () => {
		expect(daysLabel([1, 2, 3, 4, 5])).toBe('Weekdays');
		expect(daysLabel([6, 0])).toBe('Weekends');
		expect(daysLabel([0, 1, 2, 3, 4, 5, 6])).toBe('Every day');
		expect(daysLabel([0, 3, 1])).toBe('Mon, Wed, Sun');
	});
	it('joins windows of the same days and separates the rest', () => {
		expect(
			summarizeSchedule({
				windows: [
					{ days: [1, 2, 3, 4, 5], start: '07:00', end: '08:00' },
					{ days: [6, 0], start: '09:00', end: '22:00' },
					{ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' }
				]
			})
		).toBe('Weekdays 07:00–08:00, 18:00–22:00; Weekends 09:00–22:00');
		expect(summarizeSchedule({ windows: [] })).toBe('');
		expect(summarizeSchedule(null)).toBe('');
	});
});

describe('summary with date overrides', () => {
	const NOW = Date.UTC(2026, 11, 8, 18, 0);
	const base = { tz: 'America/Chicago', windows: [{ days: [1], start: '07:00', end: '08:00' }] };
	it('counts upcoming overrides only (today on)', () => {
		const o = (date: string) => ({ date, windows: [] });
		expect(summarizeSchedule({ ...base, overrides: [o('2026-12-07')] }, NOW)).toBe(
			'Mon 07:00–08:00'
		);
		expect(summarizeSchedule({ ...base, overrides: [o('2026-12-08')] }, NOW)).toBe(
			'Mon 07:00–08:00 · 1 day changed'
		);
		expect(summarizeSchedule({ ...base, overrides: [o('2026-12-08'), o('2026-12-20')] }, NOW)).toBe(
			'Mon 07:00–08:00 · 2 days changed'
		);
	});
	it('no weekly windows: only the count, or nothing', () => {
		expect(
			summarizeSchedule(
				{ tz: 'UTC', windows: [], overrides: [{ date: '2026-12-20', windows: [] }] },
				NOW
			)
		).toBe('1 day changed');
		expect(
			summarizeSchedule(
				{ tz: 'UTC', windows: [], overrides: [{ date: '2026-12-01', windows: [] }] },
				NOW
			)
		).toBe('');
	});
});
