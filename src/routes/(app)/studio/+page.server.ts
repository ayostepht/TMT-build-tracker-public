import { fail, redirect } from '@sveltejs/kit';
import { ApiError } from '#lib/server/access.ts';
import { createBuild } from '#lib/server/builds/create.ts';
import { draftRows } from '#lib/server/builds/list.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listDesigns } from '#lib/server/designs/designs.ts';
import { listTemplatesFor } from '#lib/server/templates/fork.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent, locals }) => {
	const { teams, activeTeamId } = await parent();
	const db = getDb();
	const writable = teams.filter((t) => t.role !== 'viewer');
	const nameOf = new Map(teams.map((t) => [t.id, t.name]));
	const roleOf = new Map(teams.map((t) => [t.id, t.role]));
	const drafts = (
		await draftRows(
			db,
			teams.map((t) => t.id)
		)
	).map((d) => ({
		...d,
		workspace: nameOf.get(d.organizationId) ?? '',
		// Viewers can open a draft but not rename or delete it (the server refuses; the page says so first).
		canEdit: roleOf.get(d.organizationId) !== 'viewer'
	}));
	const gallery = (locals.user ? await listDesigns(db, locals.user.id) : [])
		.slice(0, 6)
		.map((g) => ({
			id: g.id,
			slug: g.slug,
			name: g.name,
			hasSnapshot: g.hasSnapshot,
			colors: g.roles.map((r) => r.hex)
		}));
	return {
		gallery,
		drafts,
		workspaces: await Promise.all(
			writable.map(async (t) => ({
				id: t.id,
				name: t.name,
				templates: (await listTemplatesFor(db, t.id)).map((tp) => ({ id: tp.id, name: tp.name }))
			}))
		),
		workspaceId: writable.find((t) => t.id === activeTeamId)?.id ?? writable[0]?.id ?? null
	};
};

/** "Draft 1", "Draft 2", ...: the first number not already used by a draft in the workspace. */
function nextDraftName(taken: string[]): string {
	const used = new Set(taken.map((n) => n.toLowerCase()));
	for (let i = 1; ; i++) if (!used.has(`draft ${i}`)) return `Draft ${i}`;
}

export const actions: Actions = {
	create: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Sign in to continue' });
		const f = await request.formData();
		const s = (k: string) => String(f.get(k) ?? '').trim();
		const db = getDb();
		const orgId = s('organizationId');
		const taken = (await draftRows(db, [orgId])).map((d) => d.name);
		let id: string;
		try {
			id = await createBuild(
				db,
				{
					organizationId: orgId,
					templateId: s('templateId'),
					designId: null,
					name: s('name') || nextDraftName(taken),
					kind: 'draft'
				},
				locals.user.id
			);
		} catch (e) {
			if (e instanceof ApiError) return fail(e.status, { error: e.message });
			throw e;
		}
		redirect(303, `/builds/${id}/design`);
	}
};
