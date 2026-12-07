import { sanePrintSeconds } from '#lib/domain/format.ts';
import { isObj, type Obj } from '#lib/domain/guards.ts';
/** Klipper via Moonraker: WebSocket JSON-RPC with `printer.objects.subscribe`. Read-only. */
import type { PrinterStatus } from '#lib/printers/status.ts';
import { shareLinkFor, shareLinkUrl } from '#lib/printers/share-link.ts';
import {
	guardedFetch,
	isRedirect,
	MAX_REMOTE_MESSAGE_BYTES,
	readJsonCapped,
	REDIRECT_MESSAGE,
	resolveAllowed,
	safeFileName,
	safeText
} from '../outbound';
import {
	CONNECT_TIMEOUT_MS,
	FLOODED_MESSAGE,
	HostileGuard,
	linkBackoff,
	LINK_SILENT_CLOSE_MS,
	MessageBudget,
	num,
	OVERSIZED_MESSAGE,
	safeError,
	StatusSubject,
	temp,
	type AdapterHandle,
	type PrinterConfig
} from '../types';
import { openSocket, type SocketLike, type SocketPin } from '../ws-client';

/** Merge a (partial) status update into the accumulated object tree. */
export function mergeStatus(into: Obj, patch: Obj): Obj {
	for (const [k, v] of Object.entries(patch)) {
		// A JSON `__proto__` key would otherwise merge into Object.prototype.
		if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
		if (isObj(v) && isObj(into[k])) mergeStatus(into[k] as Obj, v);
		else into[k] = isObj(v) ? mergeStatus({}, v) : v;
	}
	return into;
}

/** Metadata requests per connection: one at a time, spaced, and a hard cap. */
export const META_MIN_INTERVAL_MS = 5000;
export const META_MAX_ASKS = 20;

/**
 * Keeps a printer that changes its file name on every message from making the server fire a
 * request each time: at most one `run` in flight, at least `minMs` between starts, at most `max`
 * in total. `want` remembers only the latest name; it is run when the slot frees and the
 * interval and cap allow (older wanted names are dropped).
 */
export class MetaQueue {
	private wanted: string | undefined;
	private busy = false;
	private last = -Infinity;
	private count = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	constructor(
		private run: (name: string) => Promise<void>,
		private alive: () => boolean,
		private minMs = META_MIN_INTERVAL_MS,
		private max = META_MAX_ASKS
	) {}
	want(name: string) {
		this.wanted = name;
		this.pump();
	}
	stop() {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.wanted = undefined;
	}
	private pump() {
		if (this.busy || this.timer || this.wanted === undefined || !this.alive()) return;
		if (this.count >= this.max) return void (this.wanted = undefined);
		const wait = this.last + this.minMs - Date.now();
		if (wait > 0) {
			this.timer = setTimeout(() => {
				this.timer = undefined;
				this.pump();
			}, wait);
			return;
		}
		const name = this.wanted;
		this.wanted = undefined;
		this.busy = true;
		this.count++;
		this.last = Date.now();
		void this.run(name)
			.catch(() => {})
			.finally(() => {
				this.busy = false;
				this.pump();
			});
	}
}

const BASE_OBJECTS = {
	print_stats: null,
	display_status: null,
	virtual_sdcard: null,
	extruder: ['temperature', 'target'],
	heater_bed: ['temperature', 'target']
};
/** The most common chamber thermometer name (COSMOS lists it); the first preference. */
export const CHAMBER_OBJECT = 'temperature_sensor chamber';
/**
 * Klipper object kinds that carry a read-only `temperature` field and are plausible chamber
 * thermometers, in preference order. Never anything that heats or moves on its own account:
 * only `temperature` is subscribed.
 */
const CHAMBER_KINDS = ['temperature_sensor', 'heater_generic', 'temperature_fan'] as const;
/**
 * Names configs commonly give the chamber thermometer, most likely first (compared
 * case-insensitively). After these, any name containing `chamber` or `enclosure` is a last tier.
 * Anything else (mcu, host, raspberry_pi, toolhead, nevermore, ...) is never a chamber.
 */
const CHAMBER_NAMES = [
	'chamber',
	'chamber_temp',
	'chamber_temperature',
	'chamber_heater',
	'chamber_fan',
	'enclosure',
	'enclosure_temp',
	'box'
];
/** Plain Klipper names only: the chosen name is echoed into a subscribe, so nothing exotic. */
const SAFE_OBJECT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/;

/**
 * Choose the one chamber thermometer from a printer's object names (untrusted remote input:
 * non-strings, over-long and odd names are skipped). Order: name tier first (allow-list order,
 * then the `chamber`/`enclosure` substring tier), then kind (`temperature_sensor`,
 * `heater_generic`, `temperature_fan`), then alphabetical by full name so the result never depends
 * on the printer's list order. Undefined when nothing fits.
 */
export function pickChamberObject(listed: Iterable<unknown>): string | undefined {
	let best: { key: string; rank: number; kind: number } | undefined;
	let seen = 0;
	for (const o of listed) {
		if (++seen > MAX_LISTED_OBJECTS) break;
		if (typeof o !== 'string' || o.length > MAX_OBJECT_NAME) continue;
		const sp = o.indexOf(' ');
		if (sp < 1) continue;
		const kind = CHAMBER_KINDS.indexOf(o.slice(0, sp) as (typeof CHAMBER_KINDS)[number]);
		const name = o.slice(sp + 1);
		if (kind < 0 || !SAFE_OBJECT_NAME.test(name)) continue;
		const lower = name.toLowerCase();
		let rank = CHAMBER_NAMES.indexOf(lower);
		if (rank < 0) {
			if (!lower.includes('chamber') && !lower.includes('enclosure')) continue;
			rank = CHAMBER_NAMES.length;
		}
		if (
			!best ||
			rank < best.rank ||
			(rank === best.rank && (kind < best.kind || (kind === best.kind && o < best.key)))
		)
			best = { key: o, rank, kind };
	}
	return best?.key;
}
/** What the extra objects are asked for: only the chosen chamber's temperature. */
const extraObjects = (listed: Iterable<unknown>): Obj => {
	const pick = pickChamberObject(listed);
	return pick ? { [pick]: ['temperature'] } : {};
};
/** Most object names read from `printer.objects.list` (COSMOS lists about 200), and their length. */
export const MAX_LISTED_OBJECTS = 1000;
export const MAX_OBJECT_NAME = 100;

/** The few numbers read from a file's slicer metadata (`/server/files/metadata`). */
export interface FileMeta {
	/** Slicer's estimated print time, seconds. */
	estimatedSec?: number;
	layerCount?: number;
}
/** Most layers a print can plausibly have (0.01 mm layers on a 1 m part are 100000). */
export const MAX_LAYER_COUNT = 100_000;

/** A layer number from the printer: a positive whole number up to `MAX_LAYER_COUNT`, else undefined. */
const layerNo = (v: unknown): number | undefined => {
	const n = num(v);
	return n !== undefined && Number.isInteger(n) && n > 0 && n <= MAX_LAYER_COUNT ? n : undefined;
};

/** Reads only the numeric fields we use, each checked; text fields are never used. */
export function parseFileMeta(j: unknown): FileMeta | null {
	const r = isObj(j) && isObj(j.result) ? j.result : null;
	if (!r) return null;
	const out: FileMeta = {};
	const est = num(r.estimated_time);
	// Same bounds as `sanePrintSeconds`: more than 0 and at most 30 days.
	if (est !== undefined && sanePrintSeconds(0, est) !== null) out.estimatedSec = Math.round(est);
	const lc = num(r.layer_count);
	if (lc !== undefined && Number.isInteger(lc) && lc > 0 && lc <= MAX_LAYER_COUNT)
		out.layerCount = lc;
	return out.estimatedSec === undefined && out.layerCount === undefined ? null : out;
}

/**
 * Time left. With a slicer estimate: `estimate * (1 - progress)` (progress as the printer reports
 * it), or `estimate - print_duration` when there is no progress; clamped to 0..estimate. Without
 * one: elapsed / progress extrapolation (the behaviour before metadata was read).
 */
export function remainingSeconds(
	meta: FileMeta | undefined,
	frac: number | undefined,
	elapsed: number | undefined
): number | undefined {
	const est = meta?.estimatedSec;
	if (est !== undefined) {
		if (frac !== undefined) return Math.round(Math.min(est, Math.max(0, est * (1 - frac))));
		if (elapsed !== undefined) return Math.round(Math.min(est, Math.max(0, est - elapsed)));
		return undefined;
	}
	if (elapsed && frac && frac > 0.01) return Math.max(0, Math.round(elapsed / frac - elapsed));
	return undefined;
}

/**
 * `chamberKey`: the one subscribed chamber object to read (own property only); `null` reads no
 * chamber; `undefined` (callers without a connection, e.g. tests) picks among the keys of `st`.
 * The link connection always passes a string or `null`, so an emit never scans keys.
 */
export function normalizeMoonraker(
	st: Obj,
	meta?: FileMeta,
	chamberKey?: string | null
): PrinterStatus {
	const ps = isObj(st.print_stats) ? st.print_stats : {};
	const ds = isObj(st.display_status) ? st.display_status : {};
	const vs = isObj(st.virtual_sdcard) ? st.virtual_sdcard : {};
	const ex = isObj(st.extruder) ? st.extruder : {};
	const hb = isObj(st.heater_bed) ? st.heater_bed : {};
	const key = chamberKey === undefined ? pickChamberObject(Object.keys(st)) : chamberKey;
	const chamberRaw = key != null && Object.hasOwn(st, key) ? st[key] : null;
	const chamber = isObj(chamberRaw) ? chamberRaw : null;
	const info = isObj(ps.info) ? ps.info : {};
	const st0 = typeof ps.state === 'string' ? ps.state : 'standby';
	const state: PrinterStatus['state'] =
		st0 === 'printing'
			? 'printing'
			: st0 === 'paused'
				? 'paused'
				: st0 === 'complete'
					? 'done'
					: st0 === 'cancelled'
						? 'failed'
						: st0 === 'error'
							? 'error'
							: 'idle';
	let frac = num(ds.progress) ?? num(vs.progress);
	if (state === 'done') frac = 1;
	const elapsed = num(ps.print_duration);
	const out: PrinterStatus = {
		state,
		progress: state === 'idle' ? null : frac === undefined ? null : Math.round(frac * 1000) / 10,
		fileName: state !== 'idle' ? safeFileName(ps.filename) : undefined,
		nozzleC: temp(ex.temperature),
		bedC: temp(hb.temperature)
	};
	const chamberC = chamber ? temp(chamber.temperature) : undefined;
	if (chamberC !== undefined) out.chamberC = chamberC;
	if (state === 'printing' || state === 'paused' || state === 'done') {
		// Some firmware reports null layers: then only the file's total (if known) is shown.
		out.layer = layerNo(info.current_layer);
		out.totalLayers = layerNo(info.total_layer) ?? meta?.layerCount;
		out.elapsedSec = elapsed === undefined ? undefined : Math.round(elapsed);
		if (state !== 'done') {
			const left = remainingSeconds(meta, frac, elapsed);
			if (left !== undefined) out.remainingSec = left;
		}
	}
	if (st0 === 'cancelled') out.cancelled = true;
	if (state === 'error') out.message = safeText(ps.message, 200) || 'Klipper error';
	return out;
}

export function connectMoonraker(cfg: PrinterConfig): AdapterHandle {
	const subj = new StatusSubject();
	// OctoEverywhere shared link: https/wss to the link host (the web interface's own paths), no
	// port. A relay that hangs up must not be re-dialled every few seconds, so `attempt` resets
	// only once a valid message arrived and the delays are the slower `linkBackoff` ones. Without a
	// link nothing is dialled (`guarded`).
	const found = shareLinkFor(cfg.kind, cfg.secrets);
	if (!found) {
		subj.emit({
			state: 'error',
			progress: null,
			message: 'The OctoEverywhere shared link is missing.'
		});
		return { status$: (cb) => subj.subscribe(cb), close: () => (subj.closed = true) };
	}
	const link = found;
	let ws: SocketLike | null = null;
	let attempt = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let ping: ReturnType<typeof setInterval> | undefined;
	let stale: ReturnType<typeof setTimeout> | undefined;
	let connectTimer: ReturnType<typeof setTimeout> | undefined;
	let acc: Obj = {};
	let metaQueue: MetaQueue | undefined;
	const hostile = new HostileGuard();
	const delay = () => linkBackoff(attempt++);

	/**
	 * Close the socket we hold (it hung, or went silent) and retry on `linkBackoff`. The close handler ignores it because `ws` is cleared first.
	 */
	const dropSocket = (message: string) => {
		const s = ws;
		ws = null;
		if (s) {
			s.onmessage = null;
			try {
				s.close();
			} catch {
				/* ignore */
			}
		}
		clearInterval(ping);
		clearTimeout(stale);
		clearTimeout(connectTimer);
		if (subj.closed) return;
		subj.emit({ state: 'offline', progress: null, message });
		clearTimeout(retry);
		retry = setTimeout(() => void open(), delay());
	};
	const armStale = () => {
		clearTimeout(stale);
		const STALE = 45000;
		stale = setTimeout(() => {
			// Report it, but keep the socket until the long silence limit.
			subj.emit({ state: 'offline', progress: null, message: 'No data from the printer' });
			stale = setTimeout(
				() => dropSocket('No data from the printer'),
				LINK_SILENT_CLOSE_MS - STALE
			);
		}, STALE);
	};
	const reconnect = () => {
		clearInterval(ping);
		clearTimeout(stale);
		if (subj.closed) return;
		subj.emit({ state: 'offline', progress: null, message: 'Disconnected' });
		clearTimeout(retry);
		retry = setTimeout(() => void open(), delay());
	};

	async function open() {
		if (subj.closed) return;
		metaQueue?.stop();
		let named: string; // http(s) origin the REST calls go to
		let wsBase: string;
		let pin: SocketPin | undefined; // the validated public address the socket must dial
		try {
			// Resolved and validated on every (re)connect; both requests go to the validated public
			// address, which the socket is pinned to as well.
			const t = await resolveAllowed(link.host, undefined, { allowShareLink: true });
			pin = { ip: t.ip, family: t.family, servername: link.host };
			named = link.origin;
			wsBase = `wss://${link.host}`;
		} catch (e) {
			if (subj.closed) return;
			subj.emit({ state: 'error', progress: null, message: safeError(e) });
			retry = setTimeout(() => void open(), delay());
			return;
		}
		if (subj.closed) return;
		let query = '';
		if (cfg.secrets.apiKey) {
			// Browsers/WebSocket cannot set headers: trade the API key for a one-shot token.
			try {
				const r = await guardedFetch(shareLinkUrl(named, '/access/oneshot_token'), {
					headers: { 'X-Api-Key': cfg.secrets.apiKey },
					signal: AbortSignal.timeout(5000),
					allowShareLink: true
				});
				if (isRedirect(r.status)) throw new Error(REDIRECT_MESSAGE);
				const j = (await readJsonCapped(r)) as { result?: string };
				if (j.result) query = `?token=${encodeURIComponent(j.result)}`;
			} catch (e) {
				subj.emit({ state: 'offline', progress: null, message: safeError(e) });
				retry = setTimeout(() => void open(), delay());
				return;
			}
			if (subj.closed) return;
		}
		let sock: SocketLike;
		try {
			sock = openSocket(`${wsBase}/websocket${query}`, pin ? { pin } : undefined);
		} catch (e) {
			subj.emit({ state: 'offline', progress: null, message: safeError(e) });
			retry = setTimeout(() => void open(), delay());
			return;
		}
		ws = sock;
		const budget = new MessageBudget();
		// A peer that accepts the TCP connection but never finishes the handshake.
		clearTimeout(connectTimer);
		connectTimer = setTimeout(() => {
			if (ws === sock && sock.readyState === 0) dropSocket('Timed out connecting to the printer');
		}, CONNECT_TIMEOUT_MS);
		/** Oversized, non-text or flooding peer: drop the socket and come back on a long backoff. */
		const tooBig = (message = OVERSIZED_MESSAGE) => {
			ws = null; // the close handler below then ignores this socket
			sock.onmessage = null;
			clearInterval(ping);
			clearTimeout(stale);
			try {
				sock.close();
			} catch {
				/* ignore */
			}
			clearTimeout(connectTimer);
			subj.emit({ state: 'error', progress: null, message });
			clearTimeout(retry);
			// Never faster than the slow link backoff either.
			retry = setTimeout(() => void open(), Math.max(hostile.trip(), linkBackoff(attempt++)));
		};
		// Slicer metadata of the file being printed: one GET per file name per connection (a
		// reconnect asks again), never on later status updates, through the same guarded link
		// request as the one-shot token. Any failure is silent.
		let meta: FileMeta | undefined;
		let metaFile: string | undefined;
		let wasActive = false;
		const askMeta = (name: string): Promise<void> =>
			(async () => {
				try {
					const r = await guardedFetch(
						shareLinkUrl(named, `/server/files/metadata?filename=${encodeURIComponent(name)}`),
						{
							headers: cfg.secrets.apiKey ? { 'X-Api-Key': cfg.secrets.apiKey } : {},
							signal: AbortSignal.timeout(5000),
							allowShareLink: true
						}
					);
					if (isRedirect(r.status) || !r.ok) return;
					const m = parseFileMeta(await readJsonCapped(r));
					// A later name may be wanted by now: an answer for an older one is dropped.
					if (!m || subj.closed || ws !== sock || metaFile !== name) return;
					meta = m;
					emitStatus(true);
				} catch {
					/* no metadata: the status stays as it is */
				}
			})();
		const queue = new MetaQueue(askMeta, () => !subj.closed && ws === sock);
		metaQueue = queue;
		// The one chamber object asked for in this connection's fuller subscribe (null: none, or the
		// printer refused it). Scoped to this `open()` call, so a reconnect starts from null.
		let chamberKey: string | null = null;
		const emitStatus = (fromMeta = false) => {
			subj.emit(normalizeMoonraker(acc, meta, chamberKey));
			if (fromMeta) return;
			const ps = isObj(acc.print_stats) ? acc.print_stats : {};
			const name = ps.filename;
			const nowActive = ps.state === 'printing' || ps.state === 'paused';
			// A new print (also of the same file name, which may have been re-sliced) or a new name.
			const fresh = nowActive && (!wasActive || name !== metaFile);
			wasActive = nowActive;
			if (
				fresh &&
				typeof name === 'string' &&
				name &&
				name.length <= 255 &&
				// eslint-disable-next-line no-control-regex
				!/[\u0000-\u001f]/.test(name)
			) {
				metaFile = name;
				meta = undefined;
				queue.want(name);
			}
		};
		let subscribed = false;
		let withExtra = false;
		let listAnswered = false;
		const sendSubscribe = (extra: Obj) =>
			sock.send(
				JSON.stringify({
					jsonrpc: '2.0',
					method: 'printer.objects.subscribe',
					params: { objects: { ...BASE_OBJECTS, ...extra } },
					id: 1
				})
			);
		sock.onopen = () => {
			clearTimeout(connectTimer);
			acc = {};
			armStale();
			// Subscribe at once, then ask which objects exist: a listed chamber sensor is added by a
			// second, fuller subscribe (a refusal falls back to the plain set, see the `id === 1`
			// error branch). Both are read requests.
			subscribed = true;
			sendSubscribe({});
			sock.send(JSON.stringify({ jsonrpc: '2.0', method: 'printer.objects.list', id: 3 }));
			clearInterval(ping);
			ping = setInterval(() => {
				if (sock.readyState === 1)
					sock.send(JSON.stringify({ jsonrpc: '2.0', method: 'server.info', id: 2 }));
			}, 15000);
		};
		sock.onmessage = (ev) => {
			// Event-handler throws are uncaught exceptions (deep JSON can overflow the stack).
			try {
				handle(ev.data);
			} catch {
				/* hostile or malformed frame: ignore it */
			}
		};
		const handle = (data: unknown, bytes?: number) => {
			// Checked before JSON.parse: nothing over the cap, or past the per-second budget, is parsed.
			// (The socket already refuses a frame over the cap while it is received.)
			if (typeof data !== 'string') return tooBig();
			const size = bytes ?? Buffer.byteLength(data);
			if (size > MAX_REMOTE_MESSAGE_BYTES) return tooBig();
			if (!budget.take(size)) return tooBig(FLOODED_MESSAGE);
			const m: unknown = JSON.parse(data);
			if (!isObj(m)) return;
			attempt = 0;
			hostile.good();
			armStale();
			if (m.id === 3) {
				// printer.objects.list: only the (capped) names matter, and only the chamber is used.
				if (listAnswered || !subscribed) return;
				listAnswered = true;
				const names = isObj(m.result) && Array.isArray(m.result.objects) ? m.result.objects : [];
				const extra = extraObjects(names.slice(0, MAX_LISTED_OBJECTS));
				const asked = Object.keys(extra)[0];
				if (asked !== undefined) {
					withExtra = true;
					chamberKey = asked;
					sendSubscribe(extra);
				}
			} else if (m.id === 1 && isObj(m.error) && withExtra) {
				// The fuller subscribe was refused: ask for the plain set again.
				withExtra = false;
				chamberKey = null;
				sendSubscribe({});
			} else if (m.id === 1 && isObj(m.result) && isObj(m.result.status)) {
				acc = mergeStatus({}, m.result.status);
				emitStatus();
			} else if (
				m.method === 'notify_status_update' &&
				Array.isArray(m.params) &&
				isObj(m.params[0])
			) {
				mergeStatus(acc, m.params[0]);
				emitStatus();
			} else if (m.id === 2 && subj.current?.state === 'offline') {
				emitStatus();
			}
		};
		sock.onerror = () => {};
		sock.onclose = (ev) => {
			clearTimeout(connectTimer);
			if (ws !== sock) return;
			// 1009: the socket refused a message over the size cap while it arrived.
			if (ev?.code === 1009) tooBig();
			else reconnect();
		};
	}
	void open();

	return {
		status$: (cb) => subj.subscribe(cb),
		close: () => {
			metaQueue?.stop();
			subj.closed = true;
			clearInterval(ping);
			clearTimeout(retry);
			clearTimeout(stale);
			clearTimeout(connectTimer);
			const s = ws;
			ws = null;
			try {
				s?.close();
			} catch {
				/* ignore */
			}
		}
	};
}
