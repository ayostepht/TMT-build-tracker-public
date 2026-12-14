import { describe, expect, it } from 'vitest';
import {
	buildEventGeneration,
	emitBuildEvent,
	noteWorkspaceChange,
	subscribeBuildEvents
} from './events';

describe('noteWorkspaceChange', () => {
	it('moves the generation and emits nothing to subscribers', () => {
		const seen: unknown[] = [];
		const off = subscribeBuildEvents('b1', (e) => seen.push(e));
		const before = buildEventGeneration();
		noteWorkspaceChange();
		expect(buildEventGeneration()).toBe(before + 1);
		expect(seen).toEqual([]);
		emitBuildEvent('b1', { type: 'changed', kind: 'x', by: null, at: 'now' });
		expect(buildEventGeneration()).toBe(before + 2);
		expect(seen).toHaveLength(1);
		off();
	});
});
