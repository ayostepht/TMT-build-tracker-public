import { describe, expect, it } from 'vitest';
import { PHASE_LABELS, phaseLabel } from './phase-labels.ts';
import { BUILD_PHASES } from './types.ts';

describe('phase labels', () => {
	it('has a non-empty label for every phase and nothing else', () => {
		expect(Object.keys(PHASE_LABELS).sort()).toEqual([...BUILD_PHASES].sort());
		for (const p of BUILD_PHASES) expect(phaseLabel(p).length).toBeGreaterThan(0);
	});
	it('capitalises and words the phases for makers', () => {
		expect(phaseLabel('design')).toBe('Design');
		expect(phaseLabel('done')).toBe('Handed off');
	});
	it('passes an unknown id through', () => {
		expect(phaseLabel('mystery')).toBe('mystery');
	});
});
