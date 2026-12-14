import { describe, expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import { findBuiltWorker } from './convert.ts';

const at = (p: string) => pathToFileURL(p).href;

describe('findBuiltWorker', () => {
	it("prefers the worker of the running server's own build over the cwd one", () => {
		const own = '/data/e2e/app/worker/convert-worker.js';
		const other = '/repo/build/worker/convert-worker.js';
		const found = findBuiltWorker(at('/data/e2e/app/server/chunks/convert-abc.js'), '/repo', (p) =>
			[own, other].includes(p)
		);
		expect(found).toBe(own);
	});

	it('falls back to <cwd>/build/worker', () => {
		const cwdWorker = '/app/build/worker/convert-worker.js';
		const found = findBuiltWorker(at('/somewhere/else/chunk.js'), '/app', (p) => p === cwdWorker);
		expect(found).toBe(cwdWorker);
	});

	it('returns null in dev when no build exists', () => {
		expect(
			findBuiltWorker(at('/repo/src/lib/server/models/convert.ts'), '/repo', () => false)
		).toBe(null);
	});
});
