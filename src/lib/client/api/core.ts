import { clearPrivateCaches } from '../private-caches.ts';

/**
 * A failed API call. `message` is the server's `error` text (so `catch (e) { e.message }` keeps
 * working); `status` is the HTTP status, `code` the JSON body's `code` (e.g. 'build-started') and
 * `body` the whole parsed JSON body ({} when the body was not JSON).
 */
export class ApiError extends Error {
	status: number;
	code: string | null;
	body: Record<string, unknown>;
	constructor(message: string, status: number, body: Record<string, unknown> = {}) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.code = typeof body.code === 'string' ? body.code : null;
		this.body = body;
	}
}

async function request<T>(
	method: string,
	url: string,
	init: { headers?: HeadersInit; body?: BodyInit }
): Promise<T> {
	const res = await fetch(url, { method, headers: init.headers, body: init.body });
	let data: { error?: string } & Record<string, unknown> = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	// The session is gone: drop cached private kit models (fire and forget, never throws).
	if (res.status === 401 && url.startsWith('/api/')) void clearPrivateCaches();
	if (!res.ok)
		throw new ApiError(
			typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
			res.status,
			data
		);
	return data as T;
}

export const call = <T = Record<string, never>>(method: string, url: string, body?: unknown) =>
	request<T>(method, url, {
		headers: body === undefined ? undefined : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});

/**
 * Same as `call` for a Blob or FormData body. Pass `contentType` for a Blob; leave it out for FormData
 * (the browser sets the multipart boundary).
 */
export const callRaw = <T = Record<string, never>>(
	method: string,
	url: string,
	body: Blob | FormData,
	contentType?: string
) =>
	request<T>(method, url, {
		headers: contentType ? { 'content-type': contentType } : undefined,
		body
	});

export const b = (id: string) => `/api/builds/${encodeURIComponent(id)}`;
export const tpl = (id: string) => `/api/templates/${encodeURIComponent(id)}`;
