import { ApiError, requireEditor, requireMember, requireNotDemo } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import { getDb } from '#lib/server/db/index.ts';
import { clearPlanUnitsCache } from '#lib/server/builds/plan-units.ts';
import { validateSchedule } from '#lib/domain/schedule-windows.ts';
import { getPrinterSchedules, savePrinterSchedule } from '#lib/server/org-settings.ts';
import { emitPrinterEvent } from '#lib/server/printers/bus.ts';
import { getPrinter } from '#lib/server/printers/store.ts';
import type { RequestHandler } from './$types';

/**
 * Print planner: one printer's "when can someone be here?" schedule (a workspace setting, never a
 * printer command). Members read; editors and owners write; a printer of another workspace is a 404.
 */
async function printerOrg(id: string): Promise<string> {
	const p = await getPrinter(getDb(), id);
	if (!p) throw new ApiError(404, 'Not found');
	return p.organizationId;
}

export const GET: RequestHandler = (event) =>
	respond(async () => {
		const db = getDb();
		const userId = requireUserId(event);
		const org = await printerOrg(event.params.id);
		const role = await requireMember(db, org, userId);
		return {
			schedule: (await getPrinterSchedules(db, org))[event.params.id] ?? null,
			canEdit: role !== 'viewer'
		};
	});

export const PUT: RequestHandler = (event) =>
	respond(async () => {
		const db = getDb();
		const userId = requireUserId(event);
		requireNotDemo(event.locals.user);
		const org = await printerOrg(event.params.id);
		await requireEditor(db, org, userId); // 404 for non-members, 403 for viewers
		const body = (await readJson(event)) as { schedule?: unknown } | null;
		const raw = body && typeof body === 'object' && 'schedule' in body ? body.schedule : body;
		let schedule = null;
		// null, {} or no windows and no properties clears; anything else must validate.
		const empty =
			raw == null ||
			(typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0);
		if (!empty) {
			const c = validateSchedule(raw);
			if (!c.ok) throw new ApiError(400, c.error);
			schedule = c.schedule;
		}
		// A save that does not mention `overrides` (the weekly-windows sheet) keeps the saved date
		// overrides; send `overrides: []` to clear them. The merge runs under the workspace lock.
		const keepOverrides = !(typeof raw === 'object' && raw && 'overrides' in raw);
		// ...and so does one that does not mention `prefer` (the preferences have their own route).
		const keepPrefer = !(typeof raw === 'object' && raw && 'prefer' in raw);
		const saved = await savePrinterSchedule(db, org, event.params.id, schedule, {
			keepOverrides,
			keepPrefer
		});
		if (saved.printerGone) throw new ApiError(404, 'Not found');
		clearPlanUnitsCache(org);
		schedule = saved.schedule;
		emitPrinterEvent(org, { type: 'config', printerId: event.params.id });
		return { schedule };
	});
