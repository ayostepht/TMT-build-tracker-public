import type { PageServerLoad } from './$types';

/**
 * The team layout (run first by `parent()`) already answers 404 for a non-member and gives the
 * team and the role.
 */
export const load: PageServerLoad = async ({ parent }) => {
	const { team, canEdit } = await parent();
	return { team: { id: team.id, slug: team.slug, name: team.name }, canEdit };
};
