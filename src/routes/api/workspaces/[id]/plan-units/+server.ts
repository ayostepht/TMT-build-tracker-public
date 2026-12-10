import { requireMember } from '#lib/server/access.ts';
import { requireUserId, respond } from '#lib/server/api.ts';
import { workspacePlanUnitsCached } from '#lib/server/builds/plan-units.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

/**
 * Print planner, one shared plan per workspace: the plan units of the workspace's OTHER active builds
 * (`?exclude=<buildId>` is the build whose plan this is), tagged with build id, name and priority, plus
 * the priority order. Members only (404 for non-members), read-only. See `workspacePlanUnits` for the
 * caps (10 builds, 2000 units: later builds are left out whole and `truncated` is set).
 * `[id]` is the workspace (organization) id.
 */
export const GET: RequestHandler = (event) =>
	respond(async () => {
		const db = getDb();
		const userId = requireUserId(event);
		await requireMember(db, event.params.id, userId);
		// A build id is a short uuid; a longer value cannot match a build and must not widen the memo's keys.
		const raw = event.url.searchParams.get('exclude');
		const exclude = raw && raw.length <= 100 ? raw : null;
		return workspacePlanUnitsCached(db, event.params.id, userId, exclude, Date.now());
	});
