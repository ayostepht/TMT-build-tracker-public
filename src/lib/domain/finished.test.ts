import { describe, expect, it } from 'vitest';
import { isFinishedBuild, printCounts, shouldReopen } from './finished.ts';
import type { BuildView, PartStatus } from './types.ts';

describe('isFinishedBuild', () => {
	it('is finished when done and everything is printed', () => {
		expect(isFinishedBuild({ phase: 'done', printed: 33, total: 33 })).toBe(true);
	});
	it('is not finished while a part is left, printing or reprinted', () => {
		expect(isFinishedBuild({ phase: 'done', printed: 32, total: 33 })).toBe(false);
	});
	it('is not finished before the done phase, even at 100% printed', () => {
		for (const phase of ['setup', 'printing', 'assembly', 'handoff'])
			expect(isFinishedBuild({ phase, printed: 5, total: 5 })).toBe(false);
	});
	it('counts a done build with no parts as finished', () => {
		expect(isFinishedBuild({ phase: 'done', printed: 0, total: 0 })).toBe(true);
	});
});

const fake = (phase: string, statuses: PartStatus[], kind = 'build'): BuildView =>
	({
		build: { phase, kind },
		parts: statuses.map((_, i) => ({ slug: `p${i}` })),
		state: Object.fromEntries(statuses.map((s, i) => [`p${i}`, { status: s }]))
	}) as unknown as BuildView;

describe('printCounts / shouldReopen', () => {
	it('counts printed over active parts', () => {
		expect(printCounts(fake('done', ['Printed', 'To print', 'Printed']))).toEqual({
			printed: 2,
			total: 3
		});
	});
	it('reopens only a finished build that has something left and kept its phase', () => {
		const done = fake('done', ['Printed', 'Printed']);
		expect(shouldReopen(done, fake('done', ['Printed', 'To print']))).toBe(true);
		expect(shouldReopen(done, fake('done', ['Printed', 'Printed']))).toBe(false);
		expect(shouldReopen(done, fake('assembly', ['Printed', 'To print']))).toBe(false);
		expect(shouldReopen(fake('done', ['Printed', 'To print']), fake('done', ['To print']))).toBe(
			false
		);
		expect(shouldReopen(fake('printing', ['Printed']), fake('printing', ['To print']))).toBe(false);
		expect(
			shouldReopen(fake('done', ['Printed'], 'draft'), fake('done', ['To print'], 'draft'))
		).toBe(false);
	});
});
