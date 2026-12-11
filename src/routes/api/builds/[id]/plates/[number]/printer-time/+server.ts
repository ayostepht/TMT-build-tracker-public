import { getDb } from '#lib/server/db/index.ts';
import { setPlanTime } from '#lib/server/builds/actions.ts';
import { ApiError } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/** `{ printerId, seconds?: number | null, grams?: number | null }`: a plate's own time on one workspace printer (editor or owner). */
export const PUT: RequestHandler = (event) =>
	respond(async () => {
		const n = Number(event.params.number);
		if (!Number.isInteger(n)) throw new ApiError(400, 'Invalid plate number');
		await setPlanTime(getDb(), event.params.id, requireUserId(event), n, await readJson(event));
	});
