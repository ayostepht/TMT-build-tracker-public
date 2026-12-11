import { describe, expect, it } from 'vitest';
import { plateForPlanned, plateSecondsOn } from './plate-time-on.ts';

const fig = (s: number | null, source: 'file' | 'user' = 'file') => ({
	estSeconds: s,
	grams: null,
	filamentGrams: {},
	source,
	fileName: null
});

describe('plateSecondsOn', () => {
	it('prefers the printer figure', () => {
		const p = { estSeconds: 36000, printerFigures: { a: fig(30000), b: fig(32000, 'user') } };
		expect(plateSecondsOn(p, 'a')).toEqual({ seconds: 30000, source: 'file', approx: false });
		expect(plateSecondsOn(p, 'b')).toEqual({ seconds: 32000, source: 'user', approx: false });
	});
	it('falls back to the plate time, approximate for a printer without a figure', () => {
		const p = { estSeconds: 36000, printerFigures: { a: fig(null) } };
		expect(plateSecondsOn(p, 'a')).toEqual({ seconds: 36000, source: 'plate', approx: true });
		expect(plateSecondsOn(p, null)).toEqual({ seconds: 36000, source: 'plate', approx: false });
		expect(plateSecondsOn(p, 'zz', { speedFactor: 1.25 })).toEqual({
			seconds: 45000,
			source: 'scaled',
			approx: true
		});
	});
	it('has no time without any', () => {
		expect(plateSecondsOn({ estSeconds: null }, 'a').seconds).toBeNull();
	});
});

describe('plateForPlanned', () => {
	it('swaps in the planned printer figure only', () => {
		const p = { estSeconds: 100, plannedPrinterId: 'a', printerFigures: { a: fig(50, 'user') } };
		expect(plateForPlanned(p)).toMatchObject({ estSeconds: 50, estSource: 'manual' });
		expect(plateForPlanned({ ...p, plannedPrinterId: 'b' }).estSeconds).toBe(100);
		expect(plateForPlanned({ ...p, plannedPrinterId: null }).estSeconds).toBe(100);
	});
});
