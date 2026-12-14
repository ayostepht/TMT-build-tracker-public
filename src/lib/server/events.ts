import { EventEmitter } from 'node:events';

export interface BuildEvent {
	type: 'changed';
	kind: string;
	by: string | null;
	at: string;
}

/** In-process pub/sub keyed by build id. Single container, so no external broker. */
const KEY = Symbol.for('tmt.build-events');
const GEN_KEY = Symbol.for('tmt.build-events.generation');
type G = typeof globalThis & { [KEY]?: EventEmitter; [GEN_KEY]?: number };
const g = globalThis as G;
const bus = (g[KEY] ??= new EventEmitter().setMaxListeners(0));

export function emitBuildEvent(buildId: string, event: BuildEvent): void {
	noteWorkspaceChange();
	bus.emit(buildId, event);
}

/**
 * Counts every build event emitted in this process (any build), plus every `noteWorkspaceChange()`. A
 * cache of derived build numbers keeps the value it was made at and drops itself when this has moved: a
 * cheap "something changed" signal that needs no hook in each writer. Writers that emit no build event
 * (build create, a renamed user, account deletion, the demo sandbox, leaving a team) call
 * `noteWorkspaceChange()` instead; anything missed is still covered by the cache's own TTL.
 * Process-local on purpose: hosted runs one container with in-process events.
 */
export function buildEventGeneration(): number {
	return g[GEN_KEY] ?? 0;
}

/**
 * Moves `buildEventGeneration()` without emitting anything: no SSE payload, no activity row. For a
 * writer whose change shows in derived numbers (workspace Stats) but is not a build event.
 */
export function noteWorkspaceChange(): void {
	g[GEN_KEY] = (g[GEN_KEY] ?? 0) + 1;
}

/** Returns an unsubscribe function. */
export function subscribeBuildEvents(buildId: string, fn: (e: BuildEvent) => void): () => void {
	bus.on(buildId, fn);
	return () => bus.off(buildId, fn);
}
