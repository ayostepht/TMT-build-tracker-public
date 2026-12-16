import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { first, getDb } from '#lib/server/db/index.ts';
import { printers } from '#lib/server/db/schema.ts';
import type { PageServerLoad } from './$types';

/**
 * One printer's page. `parent()` runs the team layout first (404 for a non-member). A printer of
 * another team and one that does not exist answer the same 404. Only the name goes to the page
 * (it has a heading before the printer store loads); everything else, and every secret-free field,
 * comes from the printer API as before.
 */
export const load: PageServerLoad = async ({ params, parent }) => {
	const { team, canEdit } = await parent();
	const row = await first(
		getDb()
			.select({ id: printers.id, name: printers.name })
			.from(printers)
			.where(and(eq(printers.id, params.id), eq(printers.organizationId, team.id)))
	);
	if (!row) error(404, 'Not found');
	return {
		team: { id: team.id, slug: team.slug, name: team.name },
		canEdit,
		printerId: row.id,
		printerName: row.name
	};
};
