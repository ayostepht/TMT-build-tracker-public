import { getDb } from '#lib/server/db/index.ts';
import { setPartPieces } from '#lib/server/builds/part-pieces.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/**
 * `{ slug, assignment }`: which pieces of one part are on which plate (`assignment` =
 * `{ "<plate>": [piece index, …] }` over every plate holding the part, or `null` to clear). Editor or owner.
 */
export const POST: RequestHandler = (event) =>
	respond(async () =>
		setPartPieces(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
