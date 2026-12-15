import { describe, expect, it } from 'vitest';
import { runLineItems, runLineText, type RunLineInput } from './now-run-line.ts';

const base: RunLineInput = {
	startedAt: null,
	now: Date.parse('2026-12-12T23:00:00'),
	estSeconds: null,
	estSource: null,
	slicerGrams: null,
	gramsPerRun: null,
	gramsSource: 'none',
	gramsApprox: false,
	gramsUnknown: 0,
	subset: false,
	locale: 'en-US'
};

describe('runLineItems', () => {
	it('says what is known for a running plate', () => {
		const t = runLineText(
			runLineItems({
				...base,
				startedAt: new Date('2026-12-12T22:15:00').toISOString(),
				estSeconds: 6000,
				estSource: 'slicer',
				gramsPerRun: 460,
				gramsSource: 'file'
			})
		);
		expect(t).toBe('Started 10:15 PM · 45m in · done about 11:55 PM · slicer 1h 40m, 460 g (kit)');
		expect(t).toMatch(/^Started .*:15.* · 45m in · done about .* · slicer 1h 40m, 460 g \(kit\)$/);
	});

	it('marks a past estimate and an own grams entry', () => {
		const t = runLineText(
			runLineItems({
				...base,
				startedAt: new Date('2026-12-12T20:00:00').toISOString(),
				estSeconds: 3600,
				estSource: 'manual',
				slicerGrams: 120
			})
		);
		expect(t).toContain('3h 00m in');
		expect(t).toContain('past the ~1.0 h estimate');
		expect(t).toContain('your estimate 1h 00m, 120 g (slicer)');
	});

	it('shows a not-started plate with its figures and adds the pace note', () => {
		expect(
			runLineText(
				runLineItems({
					...base,
					estSeconds: 3600,
					estSource: 'learned',
					gramsPerRun: 50,
					gramsApprox: true
				})
			)
		).toBe('Not started · from your slice 1h 00m, ~50 g (kit)');
		const paced = runLineText(
			runLineItems({
				...base,
				startedAt: new Date('2026-12-12T22:30:00').toISOString(),
				estSeconds: 3600,
				estSource: 'estimate',
				paced: true,
				paceRatio: 2
			})
		);
		expect(paced).toContain('at your pace');
	});

	it('is just "Not started" with nothing known; weights that miss parts read as a floor', () => {
		expect(runLineText(runLineItems(base))).toBe('Not started');
		expect(
			runLineText(runLineItems({ ...base, gramsPerRun: 300, gramsUnknown: 1, gramsSource: 'bom' }))
		).toBe('Not started · ≥ 300 g (kit estimate)');
	});
});
