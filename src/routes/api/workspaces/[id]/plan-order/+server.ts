import { ApiError, requireEditor, requireNotDemo } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import { buildRows } from '#lib/server/builds/list.ts';
import { clearPlanUnitsCache } from '#lib/server/builds/plan-units.ts';
import { getDb } from '#lib/server/db/index.ts';
import { MAX_BUILD_ORDER, updatePlannerBuildOrder } from '#lib/server/org-settings.ts';
import { emitPrinterEvent } from '#lib/server/printers/bus.ts';
import type { RequestHandler } from './$types';

/**
 * Print planner: the priority order of the workspace's builds in the shared plan, `{ order: string[] }`
 * (build ids, first = gets the printers first). Editors and owners (404 for non-members, 403 for viewers;
 * demo users are refused like the other workspace settings). Ids that are not builds of this workspace
 * are dropped; saved ids that were not sent keep their place after the sent ones (a build hidden from
 * the list stays ordered). Emits a `config` event on the workspace's printer stream so open Plan views
 * re-plan. `[id]` is the workspace id.
 */
export const PUT: RequestHandler = (event) =>
	respond(async () => {
		const db = getDb();
		const userId = requireUserId(event);
		requireNotDemo(event.locals.user);
		const org = event.params.id;
		await requireEditor(db, org, userId);
		const body = (await readJson(event)) as { order?: unknown } | null;
		const raw = body && typeof body === 'object' ? body.order : undefined;
		if (
			!Array.isArray(raw) ||
			raw.length > MAX_BUILD_ORDER ||
			raw.some((x) => typeof x !== 'string')
		)
			throw new ApiError(400, `order must be a list of at most ${MAX_BUILD_ORDER} build ids`);
		// Read, merge and write under the workspace's settings lock, so a concurrent save cannot be lost.
		const order = await updatePlannerBuildOrder(db, org, async (saved, tx) => {
			// Only builds of this workspace count: an id of another workspace is dropped, never stored.
			const known = new Set((await buildRows(tx, [org])).map((r) => r.id));
			const sent = [...new Set(raw as string[])].filter((id) => known.has(id));
			// Saved ids of builds that no longer exist are pruned here, so they never crowd out real ones.
			const kept = saved.filter((id) => known.has(id) && !sent.includes(id));
			return [...sent, ...kept];
		});
		clearPlanUnitsCache(org);
		emitPrinterEvent(org, { type: 'config', printerId: '' });
		return { order };
	});
