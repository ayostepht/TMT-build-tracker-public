import { ApiError, requireEditor, requireNotDemo } from '#lib/server/access.ts';
import { readJson, requireUserId, respond } from '#lib/server/api.ts';
import { clearPlanUnitsCache } from '#lib/server/builds/plan-units.ts';
import { getDb } from '#lib/server/db/index.ts';
import { validatePrefs } from '#lib/domain/printer-prefs.ts';
import { savePrinterPrefs } from '#lib/server/org-settings.ts';
import { emitPrinterEvent } from '#lib/server/printers/bus.ts';
import { getPrinter } from '#lib/server/printers/store.ts';
import type { RequestHandler } from './$types';

/**
 * Print planner: one printer's soft preferences ("prefer TPU on this one"), saved with its schedule without
 * touching the hours. Body `{ prefer: { materials?, colors?, roles?, parts? } | null, tz? }`: `null`, `{}` or
 * all-empty lists clear them. `tz` (an IANA zone) is only needed for a printer with no schedule yet. Editors and
 * owners only (404 for non-members and other workspaces, 403 for viewers), and never the demo (like the
 * schedule); a workspace setting, never a printer command. The answer is `{ schedule, prefer }` as stored.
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
		if (!body || typeof body !== 'object' || Array.isArray(body) || !('prefer' in body))
			throw new ApiError(400, 'Send { prefer } (null clears the preferences).');
		const c = validatePrefs(body.prefer);
		if (!c.ok) throw new ApiError(400, c.error);
		const saved = await savePrinterPrefs(db, org, printer.id, c.prefs, { tz: body.tz });
		if (!saved.ok) throw new ApiError(saved.notFound ? 404 : 400, saved.error);
		clearPlanUnitsCache(org);
		emitPrinterEvent(org, { type: 'config', printerId: printer.id });
		return { schedule: saved.schedule, prefer: saved.prefer };
	});
