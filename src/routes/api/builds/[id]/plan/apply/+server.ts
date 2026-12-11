import { getDb } from '#lib/server/db/index.ts';
import { applyPlanned } from '#lib/server/builds/actions.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/** `{ assignments: { plate, printerId }[] (at most 500) }`: accept the planner's proposal (editor or owner); pinned plates stay. */
export const POST: RequestHandler = (event) =>
	respond(async () =>
		applyPlanned(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
