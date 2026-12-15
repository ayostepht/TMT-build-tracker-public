import { clearPrivateCaches } from '../private-caches.ts';

/**
 * A failed API call. `message` is the server's `error` text (so `catch (e) { e.message }` keeps
 * working); `status` is the HTTP status, `code` the JSON body's `code` (e.g. 'build-started') and
 * `body` the whole parsed JSON body ({} when the body was not JSON).
 */
export class ApiError extends Error {
	/** True when the request never reached the server (status 0, code 'network'). */
	get isNetwork() {
		return this.status === 0 && this.code === 'network';
	}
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

/** What a maker reads when the request never reached the server (offline, dropped Wi-Fi). */
export const NETWORK_SAVE_MESSAGE = 'No connection. Your change was not saved; try again.';
export const NETWORK_READ_MESSAGE = 'No connection. Showing the last saved state.';

/** Generic text the server sends when it has nothing to say to the maker; treated as no sentence. */
const SERVER_PLACEHOLDERS = new Set(['Internal error']);

/**
 * A sentence that says what to do next for the statuses a maker can act on. A sentence the server
 * sent always wins; these are fallbacks for when it sent none.
 */
function sentenceFor(status: number, server: string | null, method: string): string | null {
	if (server && !SERVER_PLACEHOLDERS.has(server)) return server;
	if (status === 401) return 'You are signed out. Sign in again, then retry your change.';
	if (status === 403)
		return "You don't have permission to change this. Ask a team owner for editor access.";
	if (status === 413) return 'That file is too big to upload. Choose a smaller file and try again.';
	if (status >= 500)
		return method === 'GET'
			? 'The server had a problem loading this. Try again, and tell your site admin if it keeps happening.'
			: 'The server had a problem; your change was not saved. Try again, and tell your site admin if it keeps happening.';
	return null;
}

async function request<T>(
	method: string,
	url: string,
	init: { headers?: HeadersInit; body?: BodyInit }
): Promise<T> {
	let res: Response;
	try {
		res = await fetch(url, { method, headers: init.headers, body: init.body });
	} catch (e) {
		// fetch rejects with a TypeError when the request never reached a server.
		if (e instanceof TypeError) {
			throw new ApiError(method === 'GET' ? NETWORK_READ_MESSAGE : NETWORK_SAVE_MESSAGE, 0, {
				code: 'network'
			});
		}
		throw e;
	}
	let data: { error?: string } & Record<string, unknown> = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	// The session is gone: drop cached private kit models (fire and forget, never throws).
	if (res.status === 401 && url.startsWith('/api/')) void clearPrivateCaches();
	if (!res.ok) {
		const server = typeof data.error === 'string' ? data.error : null;
		throw new ApiError(
			sentenceFor(res.status, server, method) ?? server ?? `Request failed (${res.status})`,
			res.status,
			data
		);
	}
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
