import type { PageServerLoad } from './$types';

/** `parent()` runs the team layout first (404 for a non-member). The API refuses a viewer's add itself. */
export const load: PageServerLoad = async ({ parent }) => {
	const { team, canEdit } = await parent();
	return { team: { id: team.id, slug: team.slug, name: team.name }, canEdit };
};
