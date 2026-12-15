import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clearPrivateCaches = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./private-caches.ts', () => ({ clearPrivateCaches }));

import { ApiError } from './api/core.ts';
import { DuplicateError, createCustomFilament, listCustomFilaments } from './custom-filaments.ts';

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
	clearPrivateCaches.mockClear();
	fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const input = { name: 'x' } as unknown as Parameters<typeof createCustomFilament>[1];

describe('custom filaments client', () => {
	it('returns the filaments', async () => {
		fetchMock.mockResolvedValue(json(200, { filaments: [{ id: 'f' }] }));
		await expect(listCustomFilaments('o 1')).resolves.toEqual([{ id: 'f' }]);
		expect(fetchMock.mock.calls[0][0]).toBe('/api/filaments/custom?organizationId=o%201');
	});
	it('409 with existingId throws DuplicateError carrying it, the message and status', async () => {
		fetchMock.mockResolvedValue(json(409, { error: 'Already there', existingId: 'f9' }));
		const e = await createCustomFilament('o', input).catch((x) => x);
		expect(e).toBeInstanceOf(DuplicateError);
		expect(e).toBeInstanceOf(ApiError);
		expect(e.existingId).toBe('f9');
		expect(e.message).toBe('Already there');
		expect(e.status).toBe(409);
	});
	it('409 with existingId and no message keeps the old default text', async () => {
		fetchMock.mockResolvedValue(json(409, { existingId: 'f9' }));
		const e = await createCustomFilament('o', input).catch((x) => x);
		expect(e).toBeInstanceOf(DuplicateError);
		expect(e.message).toBe('Already exists');
	});
	it('409 without existingId is a plain ApiError', async () => {
		fetchMock.mockResolvedValue(json(409, { error: 'Conflict' }));
		const e = await createCustomFilament('o', input).catch((x) => x);
		expect(e).toBeInstanceOf(ApiError);
		expect(e).not.toBeInstanceOf(DuplicateError);
	});
	it('other errors throw ApiError', async () => {
		fetchMock.mockResolvedValue(json(400, { error: 'Bad color' }));
		const e = await createCustomFilament('o', input).catch((x) => x);
		expect(e).toBeInstanceOf(ApiError);
		expect([e.message, e.status]).toEqual(['Bad color', 400]);
	});
	it('a 401 clears private caches', async () => {
		fetchMock.mockResolvedValue(json(401, { error: 'Sign in' }));
		await expect(listCustomFilaments('o')).rejects.toBeInstanceOf(ApiError);
		expect(clearPrivateCaches).toHaveBeenCalledTimes(1);
	});
});
