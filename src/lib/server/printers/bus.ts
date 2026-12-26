import { EventEmitter } from 'node:events';
import type { PrinterKind, PrinterStatus } from '#lib/printers/status.ts';

export interface PrinterEvent {
	type: 'status' | 'job' | 'config';
	printerId: string;
	status?: PrinterStatus;
	lastSeenAt?: string;
}

const KEY = Symbol.for('tmt.printer-events');
type G = typeof globalThis & { [KEY]?: EventEmitter };
const g = globalThis as G;
const bus = (g[KEY] ??= new EventEmitter().setMaxListeners(0));

/** Team-level printer event stream (printers page, Now printing cards). Keyed by organization id. */
export function emitPrinterEvent(orgId: string, e: PrinterEvent): void {
	bus.emit(orgId, e);
}
export function subscribePrinterEvents(orgId: string, fn: (e: PrinterEvent) => void): () => void {
	bus.on(orgId, fn);
	return () => bus.off(orgId, fn);
}

/**
 * The newest status of each connected printer, in memory: the `printers` row is written only now
 * and then, and the printer list must not fall behind it. Holds nothing `last_status` would not.
 */
export interface LiveStatus {
	/** The connection that set it; only that one drops it. */
	owner: symbol;
	organizationId: string;
	kind: PrinterKind;
	status: PrinterStatus;
	/** The last status that was not offline (ms). */
	lastSeenMs?: number;
}

const LIVE_KEY = Symbol.for('tmt.printer-live');
type L = typeof globalThis & { [LIVE_KEY]?: Map<string, LiveStatus> };
const live = ((globalThis as L)[LIVE_KEY] ??= new Map<string, LiveStatus>());

export function setLiveStatus(printerId: string, entry: LiveStatus): void {
	live.set(printerId, entry);
}
export function dropLiveStatus(printerId: string, owner: symbol): void {
	if (live.get(printerId)?.owner === owner) live.delete(printerId);
}
export function liveStatus(printerId: string): Readonly<LiveStatus> | undefined {
	return live.get(printerId);
}
