import { getDb } from '#lib/server/db/index.ts';
import { setFilamentOnHand } from '#lib/server/builds/actions.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/**
 * Mark a color not on hand (or on hand again): `{ notOnHand: boolean, backOn?: 'YYYY-MM-DD' | null }`.
 * The print planner skips prints that need it until `backOn`. Editors and owners; not for drafts.
 */
export const PUT: RequestHandler = (event) =>
	respond(async () =>
		setFilamentOnHand(
			getDb(),
			event.params.id,
			requireUserId(event),
			event.params.role,
			await readJson(event)
		)
	);
