/**
 * Test support: a Klipper (Moonraker) printer behind an OctoEverywhere link, all on loopback. The
 * link host is made up and never resolves for real (DNS is a stub the test sets), the socket goes
 * to a `MiniWsServer`, and every `https.request` (what `guardedFetch` uses for the one-shot token
 * and the file metadata) is redirected to a local web server. Nothing leaves the machine.
 */
import http, { createServer, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { vi } from 'vitest';
import { MiniWsServer, sendJson } from './mini-ws';
import type { PrinterConfig } from './types';
import { useLoopbackSocket } from './ws-test';

export const MOCK_HOST = 'shared-testtoken12345678.octoeverywhere.com';
export const MOCK_LINK = `https://${MOCK_HOST}`;

export interface MockOpts {
	/** The status the subscribe answers with. */
	status?: unknown;
	/** `printer.objects.list`: the names, an error, or never an answer. */
	objects?: string[] | 'error' | 'silent';
	/** Refuse a subscribe that asks for a chamber object (any kind: sensor, generic heater, fan). */
	refuseChamber?: boolean;
	/** `/server/files/metadata`: a JSON value, raw text, or a bare status code. */
	metadata?: (url: URL) => unknown | number;
}

export async function linkMock(opts: MockOpts, cleanup: (() => unknown)[]) {
	const ws = new MiniWsServer();
	const methods: string[] = [];
	const subscribes: Record<string, unknown>[] = [];
	ws.onMessage = (sock, text) => {
		const m = JSON.parse(text);
		methods.push(m.method);
		if (m.method === 'printer.objects.list') {
			if (opts.objects === 'silent') return;
			if (opts.objects === 'error')
				return sendJson(sock, { jsonrpc: '2.0', id: m.id, error: { code: -32601 } });
			sendJson(sock, { jsonrpc: '2.0', id: m.id, result: { objects: opts.objects ?? [] } });
		} else if (m.method === 'printer.objects.subscribe') {
			const asked = m.params.objects as Record<string, unknown>;
			subscribes.push(asked);
			if (
				opts.refuseChamber &&
				Object.keys(asked).some((k) =>
					/^(temperature_sensor|heater_generic|temperature_fan) /.test(k)
				)
			)
				return sendJson(sock, { jsonrpc: '2.0', id: m.id, error: { code: -32602 } });
			sendJson(sock, { jsonrpc: '2.0', id: m.id, result: { status: opts.status ?? {} } });
		}
	};
	await ws.start();
	cleanup.push(() => ws.stop());
	useLoopbackSocket(ws.port);

	const metaAsks: { path: string; key: unknown }[] = [];
	const web = createServer((req: IncomingMessage, res) => {
		const url = new URL(req.url ?? '/', 'http://x');
		if (url.pathname === '/access/oneshot_token') {
			res.setHeader('content-type', 'application/json');
			return res.end('{"result":"TOK"}');
		}
		metaAsks.push({ path: url.pathname + url.search, key: req.headers['x-api-key'] });
		const r = opts.metadata?.(url) ?? 404;
		if (typeof r === 'number') return res.writeHead(r).end();
		res.setHeader('content-type', 'application/json');
		res.end(typeof r === 'string' ? r : JSON.stringify(r));
	});
	await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
	cleanup.push(() => new Promise((r) => web.close(() => r(null))));
	const webPort = (web.address() as { port: number }).port;
	const asked: { hostname: string; port: unknown; path: string; pinned?: string }[] = [];
	vi.spyOn(https, 'request').mockImplementation(((opts2: never, cb: never) => {
		const o = opts2 as {
			hostname: string;
			port: unknown;
			path: string;
			method: string;
			headers: Record<string, string>;
			lookup: (h: string, o: object, cb: (e: null, a: string) => void) => void;
		};
		let pinned: string | undefined;
		o.lookup(o.hostname, {}, (_e, a) => (pinned = a));
		asked.push({ hostname: o.hostname, port: o.port, path: o.path, pinned });
		return http.request(
			{ hostname: '127.0.0.1', port: webPort, path: o.path, method: o.method, headers: o.headers },
			cb
		);
	}) as never);
	return { ws, methods, subscribes, metaAsks, asked };
}

export const linkConfig = (secrets: Record<string, string> = {}): PrinterConfig => ({
	id: 'p',
	kind: 'moonraker',
	host: 'octoeverywhere',
	secrets: { shareLink: MOCK_LINK, ...secrets }
});
