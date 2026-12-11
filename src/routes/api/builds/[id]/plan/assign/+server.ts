import { getDb } from '#lib/server/db/index.ts';
import { assignPlanned } from '#lib/server/builds/actions.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/** `{ plates: number[] (at most 100), printerId: string | null }`: plan plates for a workspace printer (editor or owner). */
export const PUT: RequestHandler = (event) =>
	respond(async () =>
		assignPlanned(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
