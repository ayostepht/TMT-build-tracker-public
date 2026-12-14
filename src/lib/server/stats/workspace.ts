import { and, asc, eq } from 'drizzle-orm';
import {
	buildStatsSummary,
	type BuildStatsSummary,
	clampMonths,
	workspaceStats,
	type WorkspaceStats
} from '#lib/domain/stats.ts';
import { requireMember } from '../access';
import type { Db } from '../db';
import { builds } from '../db/schema';
import { loadBuildView } from '../builds/view';
import { buildEventGeneration } from '../events';

/**
 * A short memo of the per-build summaries (the expensive part: one full view per build) per workspace and
 * user. An entry is reused only while no build event has been emitted in this process since its load
 * started (`buildEventGeneration`: every `mutateBuild`, printer job link and template change emits one)
 * AND it is younger than STATS_TTL_MS. Writers that emit no build event call `noteWorkspaceChange()` (a
 * new build, a renamed user, account deletion, the demo sandbox, leaving a team); the TTL is the backstop
 * for any that don't. A deleted build emits `build.delete`. Keyed by user as well, because `loadBuildView` is per user. The membership check runs before
 * every lookup, so a warm entry never reaches a non-member. Bounded: STATS_CACHE_MAX entries, oldest
 * dropped first. Hosted runs one container with in-process events, so a per-process memo is correct.
 */
export const STATS_TTL_MS = 5000;
export const STATS_CACHE_MAX = 100;
interface Entry {
	at: number;
	gen: number;
	summaries: BuildStatsSummary[];
}
const memo = new Map<string, Entry>();
// Entries belong to one database handle (a test opens a fresh one per case; production has one).
const dbIds = new WeakMap<Db, number>();
let nextDbId = 1;
const dbIdOf = (db: Db) => {
	let id = dbIds.get(db);
	if (!id) dbIds.set(db, (id = nextDbId++));
	return id;
};

export function clearWorkspaceStatsCache(orgId?: string): void {
	for (const k of [...memo.keys()])
		if (!orgId || k.includes(`\u0001${orgId}\u0001`)) memo.delete(k);
}

async function summariesFor(db: Db, orgId: string, userId: string): Promise<BuildStatsSummary[]> {
	const key = `${dbIdOf(db)}\u0001${orgId}\u0001${userId}`;
	// Read before the loads start: an event that lands during them leaves the entry stale on arrival
	// (never served), instead of caching numbers older than the event.
	const gen = buildEventGeneration();
	const nowMs = Date.now();
	const hit = memo.get(key);
	if (hit && hit.gen === gen && nowMs - hit.at >= 0 && nowMs - hit.at < STATS_TTL_MS)
		return hit.summaries;
	const ids = await db
		.select({ id: builds.id })
		.from(builds)
		.where(and(eq(builds.organizationId, orgId), eq(builds.kind, 'build')))
		.orderBy(asc(builds.createdAt));
	const summaries: BuildStatsSummary[] = [];
	for (const { id } of ids) {
		// A summary never reads the planned printer: no live plan.
		const view = await loadBuildView(db, id, userId, { livePlan: false });
		if (view) summaries.push(buildStatsSummary(view));
	}
	// A slower concurrent load that started before a newer entry was stored never replaces it.
	const current = memo.get(key);
	if (current && current.gen > gen) return summaries;
	memo.delete(key);
	while (memo.size >= STATS_CACHE_MAX) memo.delete(memo.keys().next().value as string);
	memo.set(key, { at: nowMs, gen, summaries });
	return summaries;
}

/**
 * Stats for a team or personal workspace (both are organizations), for a member of it. Every
 * member role (owner, editor, viewer) sees the whole workspace; anyone else gets a 404
 * (`ApiError`), like the build pages. Studio drafts are not builds and are left out. Each build is
 * loaded like its own page and reduced to a summary with no personal data (`buildStatsSummary`);
 * only the aggregate leaves here. `months` is clamped to 1-24 (default 6). The per-build summaries
 * are memoised (see above); the window and totals are computed fresh from them.
 */
export async function loadWorkspaceStats(
	db: Db,
	orgId: string,
	userId: string,
	opts: { months?: unknown; now?: Date } = {}
): Promise<WorkspaceStats> {
	await requireMember(db, orgId, userId);
	const summaries = await summariesFor(db, orgId, userId);
	return workspaceStats(summaries, { months: clampMonths(opts.months), now: opts.now });
}
