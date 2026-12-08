import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb, openDb, resetClosedDbForTests } from './index';

describe('closeDb', () => {
	afterEach(async () => {
		await closeDb();
		resetClosedDbForTests();
		vi.unstubAllEnvs();
	});

	it('ends the singleton pool and makes getDb throw instead of silently reopening, until reset', async () => {
		// postgres-js connects lazily, so no database needs to be running for this.
		vi.stubEnv('DATABASE_URL', 'postgres://u:p@127.0.0.1:1/none');
		const db = getDb();
		expect(getDb()).toBe(db);
		await closeDb();
		expect(() => getDb()).toThrow(/closed/);
		resetClosedDbForTests();
		const again = getDb();
		expect(again).not.toBe(db);
	});

	it('is safe when the pool was never opened, and when called twice', async () => {
		await closeDb();
		await expect(closeDb()).resolves.toBeUndefined();
	});

	it('closing another pool does not close the singleton', async () => {
		vi.stubEnv('DATABASE_URL', 'postgres://u:p@127.0.0.1:1/none');
		const other = openDb('postgres://u:p@127.0.0.1:1/other', { max: 2 });
		await closeDb(other);
		expect(() => getDb()).not.toThrow();
	});
});
