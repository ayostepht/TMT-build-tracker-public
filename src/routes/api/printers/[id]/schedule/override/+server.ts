import { ApiError, requireEditor, requireNotDemo } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import { getDb } from '#lib/server/db/index.ts';
import { clearPlanUnitsCache } from '#lib/server/builds/plan-units.ts';
import { setScheduleOverride } from '#lib/server/org-settings.ts';
import { emitPrinterEvent } from '#lib/server/printers/bus.ts';
import { getPrinter, listPrinters } from '#lib/server/printers/store.ts';
import type { RequestHandler } from './$types';

/**
 * Print planner: change one calendar date of a printer's schedule without resending the whole thing.
 * Body `{ date: 'YYYY-MM-DD', windows: [{start, end}] | null, tz?, applyToAll? }`: a list sets the date
 * (empty = away all day), `null` removes the override. `tz` is only used for a printer that has no
 * schedule yet. `applyToAll` does the same on every printer of the workspace. Editors and owners only
 * (404 for non-members and other workspaces, 403 for viewers); a workspace setting, never a printer command.
 */
export const PUT: RequestHandler = (event) =>
	respond(async () => {
		const db = getDb();
		const userId = requireUserId(event);
		requireNotDemo(event.locals.user);
		const printer = await getPrinter(db, event.params.id);
		if (!printer) throw new ApiError(404, 'Not found');
		const org = printer.organizationId;
		await requireEditor(db, org, userId); // 404 for non-members, 403 for viewers
		const body = (await readJson(event)) as Record<string, unknown> | null;
		if (!body || typeof body !== 'object' || Array.isArray(body) || !('windows' in body))
			throw new ApiError(400, 'Send { date, windows } (windows null removes the override).');
		const { date, windows, tz } = body;
		const ids =
			body.applyToAll === true ? (await listPrinters(db, org)).map((p) => p.id) : [printer.id];
		const changed: string[] = [];
		const skipped: string[] = [];
		let schedule = null;
		for (const id of ids) {
			const r = await setScheduleOverride(db, org, id, date, windows, { tz });
			if (!r.ok) {
				// The printer asked for names the error; the others are skipped (no schedule and no tz).
				if (id === printer.id) throw new ApiError(400, r.error);
				skipped.push(id);
				continue;
			}
			if (id === printer.id) schedule = r.schedule;
			if (r.changed) {
				changed.push(id);
				emitPrinterEvent(org, { type: 'config', printerId: id });
			}
		}
		if (changed.length) clearPlanUnitsCache(org);
		return { schedule, changed, skipped };
	});
