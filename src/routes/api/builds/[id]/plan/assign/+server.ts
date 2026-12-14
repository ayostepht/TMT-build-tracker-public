import { getDb } from '#lib/server/db/index.ts';
import { assignPlanned } from '#lib/server/builds/actions.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/**
 * `{ plates: number[] (at most 100), printerId: string | null, pinned? }`: pin plates to a workspace printer
 * (editor or owner); `printerId: null` or `pinned: false` takes the pin off. A plain pin only fixes the printer
 * (a manual place, see `plan/move`, is kept when the plate stays on its printer and dropped otherwise). Unpinned
 * plates follow the live plan, nothing is saved. The workspace's plan caches are cleared after the commit.
 */
export const PUT: RequestHandler = (event) =>
	respond(async () =>
		assignPlanned(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
