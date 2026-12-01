import { describe, expect, it } from 'vitest';
import { coverageText, uploadCoverage } from './upload-coverage.ts';

describe('uploadCoverage', () => {
	it('says nothing when every plate is used', () => {
		const c = uploadCoverage([
			{ index: 1, estSeconds: 3600, use: 'used' },
			{ index: 2, estSeconds: 7200, use: 'used' }
		]);
		expect(c).toMatchObject({ totalSec: 10800, lossy: false, used: { count: 2, sec: 10800 } });
		expect(coverageText(c)).toBe('');
	});

	it('names the time of plates that are skipped or left out', () => {
		const c = uploadCoverage([
			{ index: 1, estSeconds: 48774, use: 'used' },
			{ index: 2, estSeconds: 59430, use: 'skipped' },
			{ index: 3, estSeconds: 36000, use: 'hidden' },
			{ index: 4, estSeconds: null, use: 'skipped' }
		]);
		expect(c.lossy).toBe(true);
		expect(c.skipped).toEqual({ plates: [2, 4], sec: 59430 });
		expect(c.hidden).toEqual({ plates: [3], sec: 36000 });
		expect(coverageText(c)).toBe(
			"The file's 4 plates add up to 40 h; the build will count 1 plate and 14 h. 2 plates with no matched part (2, 4, 17 h) will be skipped; 1 plate of options that are not in use (3, 10 h) will not be listed."
		);
		expect(coverageText(c, true)).toContain('were skipped');
	});

	it('shortens a long list', () => {
		const plates = Array.from({ length: 10 }, (_, i) => ({
			index: i + 1,
			estSeconds: 3600,
			use: i === 0 ? ('used' as const) : ('skipped' as const)
		}));
		expect(coverageText(uploadCoverage(plates))).toContain('(2, 3, 4, 5, 6, 7 and 3 more, 9.0 h)');
	});

	it('counts a plate that goes to a custom part as used, and says how many', () => {
		const c = uploadCoverage([
			{ index: 1, estSeconds: 3600, use: 'used' },
			{ index: 2, estSeconds: 5400, use: 'used', custom: true },
			{ index: 3, estSeconds: 1800, use: 'skipped' }
		]);
		expect(c.used).toEqual({ count: 2, sec: 9000, custom: 1 });
		expect(c.skipped).toEqual({ plates: [3], sec: 1800 });
		expect(coverageText(c)).toContain('will count 2 plates (1 for custom parts) and');
		// nothing left out: no note, custom or not
		expect(
			coverageText(uploadCoverage([{ index: 1, estSeconds: 60, use: 'used', custom: true }]))
		).toBe('');
	});
});
