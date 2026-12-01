import { getDb } from '#lib/server/db/index.ts';
import { applyUpload } from '#lib/server/builds/plates.ts';
import { requireNotDemo } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = (event) =>
	respond(async () => {
		const userId = requireUserId(event);
		// defence in depth: a demo user cannot obtain a parsed upload (the upload route refuses them)
		requireNotDemo(event.locals.user);
		return applyUpload(
			getDb(),
			event.params.id,
			userId,
			event.params.uploadId,
			await readJson(event)
		);
	});
