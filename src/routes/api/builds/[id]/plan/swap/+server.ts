import { getDb } from '#lib/server/db/index.ts';
import { swapPlates } from '#lib/server/builds/plan-moves.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import type { RequestHandler } from './$types';

/**
 * `{ a: { plate, printerId, after }, b: { buildId?, plate, printerId, after }, confirm? }`: swap two plates
 * (editor or owner on both builds; `b.buildId` may name another build of the same workspace). `a` and `b` are
 * each plate's NEW printer and place (`swapTargets` makes them). Same errors as `plan/move`; a refusal changes
 * nothing. Answers `{ ok, warnings }`.
 */
export const POST: RequestHandler = (event) =>
	respond(async () =>
		swapPlates(getDb(), event.params.id, requireUserId(event), await readJson(event))
	);
