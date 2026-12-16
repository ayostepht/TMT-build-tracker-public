import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageServerLoad } from './$types';

/**
 * Integrations became part of the Printers tab. `parent()` runs the team layout first, so a
 * non-member gets the same 404 as on any team page and never learns the team exists.
 */
export const load: PageServerLoad = async ({ params, parent }) => {
	await parent();
	const to = resolve('/(app)/teams/[slug]/printers', { slug: params.slug });
	redirect(308, to);
};
