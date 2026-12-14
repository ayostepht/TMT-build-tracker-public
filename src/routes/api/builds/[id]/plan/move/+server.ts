import { getDb } from '#lib/server/db/index.ts';
import { movePlate } from '#lib/server/builds/plan-moves.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/**
 * `{ plate, printerId, after?: { buildId, unitKey } | null, confirm? }`: move a plate by hand (editor or owner).
 * The plate is pinned to the printer and to its place in the queue (`after` = the unit it prints after,
 * absent or null = next). 400 `move-refused` (the printer cannot print it, `issues`), 409
 * `move-needs-confirm` (warnings in `issues`; repeat with `confirm: true`). Answers `{ ok, warnings }`.
 */
export const POST: RequestHandler = (event) =>
	respond(async () =>
		movePlate(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
