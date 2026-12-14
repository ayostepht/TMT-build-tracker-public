import { getDb } from '#lib/server/db/index.ts';
import { unpinPlates } from '#lib/server/builds/plan-moves.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/** `{ plates: number[] (at most 100) }`: take the pin and manual place off plates (editor or owner); the plan decides again. */
export const POST: RequestHandler = (event) =>
	respond(async () =>
		unpinPlates(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
