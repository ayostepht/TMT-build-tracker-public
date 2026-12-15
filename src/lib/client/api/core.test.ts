import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clearPrivateCaches = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../private-caches.ts', () => ({ clearPrivateCaches }));

import { ApiError, call, callRaw } from './core.ts';
import { uploadPhoto } from './assembly.ts';
import { uploadDesignSnapshot } from './designs.ts';
import { uploadGuidePage } from './guide.ts';

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const text = (status: number, body = 'oops') => new Response(body, { status });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
	clearPrivateCaches.mockClear();
	fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const lastInit = () => fetchMock.mock.calls[0][1] as RequestInit;

describe('call and callRaw', () => {
	it('call still sends JSON', async () => {
		fetchMock.mockResolvedValue(json(200, { ok: 1 }));
		await expect(call('POST', '/api/x', { a: 1 })).resolves.toEqual({ ok: 1 });
		expect(lastInit().headers).toEqual({ 'content-type': 'application/json' });
		expect(lastInit().body).toBe('{"a":1}');
	});
	it('callRaw sends the body untouched, without a content type when none is given', async () => {
		fetchMock.mockResolvedValue(json(200, {}));
		const form = new FormData();
		await callRaw('POST', '/api/x', form);
		expect(lastInit().body).toBe(form);
		expect(lastInit().headers).toBeUndefined();
	});
	it('does not clear caches on a 401 outside /api/', async () => {
		fetchMock.mockResolvedValue(json(401, { error: 'no' }));
		await expect(call('GET', '/other')).rejects.toBeInstanceOf(ApiError);
		expect(clearPrivateCaches).not.toHaveBeenCalled();
	});
});

describe('uploadDesignSnapshot', () => {
	const png = new Blob(['x'], { type: 'image/png' });
	it('PUTs the PNG', async () => {
		fetchMock.mockResolvedValue(json(200, { ok: true }));
		await uploadDesignSnapshot('d 1', png);
		expect(fetchMock.mock.calls[0][0]).toBe('/api/designs/d%201/snapshot');
		expect(lastInit().method).toBe('PUT');
		expect(lastInit().body).toBe(png);
		expect(lastInit().headers).toEqual({ 'content-type': 'image/png' });
	});
	it('throws ApiError with the server message and status', async () => {
		fetchMock.mockResolvedValue(json(413, { error: 'Too big' }));
		const e = await uploadDesignSnapshot('d', png).catch((x) => x);
		expect(e).toBeInstanceOf(ApiError);
		expect(e).toBeInstanceOf(Error);
		expect(e.message).toBe('Too big');
		expect(e.status).toBe(413);
	});
	it('uses the default message for a non-JSON error body', async () => {
		fetchMock.mockResolvedValue(text(502));
		await expect(uploadDesignSnapshot('d', png)).rejects.toThrow('Request failed (502)');
	});
	it('clears private caches on a 401', async () => {
		fetchMock.mockResolvedValue(json(401, { error: 'Sign in' }));
		await expect(uploadDesignSnapshot('d', png)).rejects.toBeInstanceOf(ApiError);
		expect(clearPrivateCaches).toHaveBeenCalledTimes(1);
	});
});

describe('uploadPhoto', () => {
	const photo = {
		kind: 'progress',
		caption: 'hi',
		width: 10,
		height: 20,
		file: new Blob(['f'], { type: 'image/jpeg' })
	};
	const send = () => uploadPhoto('b1', photo as Parameters<typeof uploadPhoto>[1]);
	it('POSTs FormData without a manual content type and returns the id', async () => {
		fetchMock.mockResolvedValue(json(200, { id: 'p1' }));
		await expect(send()).resolves.toBe('p1');
		expect(fetchMock.mock.calls[0][0]).toBe('/api/builds/b1/photos');
		expect(lastInit().method).toBe('POST');
		const body = lastInit().body as FormData;
		expect(body).toBeInstanceOf(FormData);
		expect(body.get('kind')).toBe('progress');
		expect(body.get('width')).toBe('10');
		expect(lastInit().headers).toBeUndefined();
	});
	it('throws when the success body has no id', async () => {
		fetchMock.mockResolvedValue(json(200, {}));
		await expect(send()).rejects.toThrow(/Upload failed/);
	});
	it('throws ApiError with message and status', async () => {
		fetchMock.mockResolvedValue(json(403, { error: 'Read only' }));
		const e = await send().catch((x) => x);
		expect(e).toBeInstanceOf(ApiError);
		expect([e.message, e.status]).toEqual(['Read only', 403]);
	});
	it('default message for a non-JSON error body', async () => {
		fetchMock.mockResolvedValue(text(500));
		await expect(send()).rejects.toThrow('Request failed (500)');
	});
	it('clears private caches on a 401', async () => {
		fetchMock.mockResolvedValue(json(401, {}));
		await expect(send()).rejects.toBeInstanceOf(ApiError);
		expect(clearPrivateCaches).toHaveBeenCalledTimes(1);
	});
});

describe('uploadGuidePage', () => {
	const img = new Blob(['i'], { type: 'image/webp' });
	it('POSTs the blob with its own content type', async () => {
		fetchMock.mockResolvedValue(json(200, { ok: true }));
		await uploadGuidePage('t1', 7, img);
		expect(fetchMock.mock.calls[0][0]).toBe('/api/templates/t1/guide/pages/7');
		expect(lastInit().method).toBe('POST');
		expect(lastInit().body).toBe(img);
		expect(lastInit().headers).toEqual({ 'content-type': 'image/webp' });
	});
	it('falls back to octet-stream for an untyped blob', async () => {
		fetchMock.mockResolvedValue(json(200, {}));
		await uploadGuidePage('t1', 1, new Blob(['i']));
		expect(lastInit().headers).toEqual({ 'content-type': 'application/octet-stream' });
	});
	it('throws ApiError with message and status', async () => {
		fetchMock.mockResolvedValue(json(400, { error: 'Bad image' }));
		const e = await uploadGuidePage('t1', 7, img).catch((x) => x);
		expect(e).toBeInstanceOf(ApiError);
		expect([e.message, e.status]).toEqual(['Bad image', 400]);
	});
	it('default message for a non-JSON error body', async () => {
		fetchMock.mockResolvedValue(text(500));
		await expect(uploadGuidePage('t1', 7, img)).rejects.toThrow('Request failed (500)');
	});
	it('clears private caches on a 401', async () => {
		fetchMock.mockResolvedValue(json(401, {}));
		await expect(uploadGuidePage('t1', 7, img)).rejects.toBeInstanceOf(ApiError);
		expect(clearPrivateCaches).toHaveBeenCalledTimes(1);
	});
});
