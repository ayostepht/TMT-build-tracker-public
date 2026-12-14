/**
 * Account deletion, data export and file cleanup for deleted workspaces.
 *
 * No schema change: `builds.created_by` has no ON DELETE rule, so deletion reassigns those rows in
 * code, in one transaction, and removes files on disk only after it commits.
 *
 * What deleting an account does:
 * - the personal workspace goes with everything in it (builds, drafts, photos, uploads, printers,
 *   custom filaments, kit copies), files included; the user's saved designs and previews go too;
 * - in a chapter with other members the membership is removed; builds the user created stay with
 *   the chapter (created_by moves to a chapter owner, else another member); the user's Studio
 *   drafts in chapters are deleted; activity and run rows keep their text but lose the person
 *   (user_id becomes null, so they show as "Someone": nothing keeps the name or email);
 * - a chapter where the user is the only member is deleted with its files;
 * - a chapter where the user is the only owner but others are members blocks the deletion
 *   ("Make someone else an owner of <chapter> first");
 * - sessions, OAuth links, verification rows and invitations sent by or addressed to the user go.
 */
import { rm, unlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { and, asc, eq, inArray, isNull, like, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { ApiError, isSiteAdmin, normalizeRole } from './access';
import { uploadsDir } from './config';
import { advisoryLock, first, type Db, type DbOrTx } from './db';
import {
	buildPhotos,
	builds,
	buildUploads,
	colorDesigns,
	customFilaments,
	workspaceCustomPieces,
	invitation,
	member,
	organization,
	templateModelJobs,
	templates,
	user,
	verification
} from './db/schema';
import { repointBuildsOffTemplates } from './builds/repoint';
import { loadBuildViewPinned } from './builds/view';
import { removeSnapshot } from './designs/files';
import { noteWorkspaceChange } from './events';
import { removeTemplateFiles } from './templates/files';
import { parseMetadata } from './teams';

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

// ---- files of deleted workspaces

/** Everything on disk that belongs to rows about to be deleted. Collected BEFORE the rows go. */
export interface FilePlan {
	/** Absolute directories to remove recursively. */
	dirs: string[];
	/** Absolute files to remove. */
	files: string[];
	/** Kit copies (templates owned by a deleted workspace): their model, print and guide files. */
	templateIds: string[];
	/** Queued STEP zips of those kit copies' conversion jobs. */
	jobInputs: string[];
	/** Designs of those kit copies (their rows cascade away): their preview images. */
	designIds: string[];
}

export const emptyPlan = (): FilePlan => ({
	dirs: [],
	files: [],
	templateIds: [],
	jobInputs: [],
	designIds: []
});

function insideUploads(p: string): boolean {
	const root = resolve(uploadsDir());
	const abs = resolve(p);
	return abs.startsWith(root + sep);
}

/** Resolve a stored path (relative to uploads, or absolute) and keep it only when it stays inside uploads. */
function storedPath(rel: string | null | undefined): string | null {
	if (!rel) return null;
	const abs = resolve(uploadsDir(), rel);
	return insideUploads(abs) ? abs : null;
}

/**
 * Files behind the builds of `orgIds` (plus the single `buildIds`), and the kit copies owned by
 * `orgIds`. Read-only; call it before deleting the rows.
 */
export async function planFiles(
	db: DbOrTx,
	opts: { orgIds?: string[]; buildIds?: string[] }
): Promise<FilePlan> {
	const plan = emptyPlan();
	const orgIds = opts.orgIds ?? [];
	const ids = new Set(opts.buildIds ?? []);
	if (orgIds.length)
		for (const r of await db
			.select({ id: builds.id })
			.from(builds)
			.where(inArray(builds.organizationId, orgIds)))
			ids.add(r.id);
	const buildIds = [...ids].filter((i) => SAFE_ID.test(i));
	const root = uploadsDir();
	for (const id of buildIds) {
		plan.dirs.push(join(root, 'photos', id), join(root, 'plates', id));
	}
	if (buildIds.length) {
		for (const p of await db
			.select({ path: buildPhotos.path, thumb: buildPhotos.thumbPath })
			.from(buildPhotos)
			.where(inArray(buildPhotos.buildId, buildIds)))
			for (const f of [storedPath(p.path), storedPath(p.thumb)]) if (f) plan.files.push(f);
		for (const u of await db
			.select({ id: buildUploads.id })
			.from(buildUploads)
			.where(inArray(buildUploads.buildId, buildIds)))
			if (SAFE_ID.test(u.id)) plan.dirs.push(join(root, '3mf', u.id));
	}
	if (orgIds.length) {
		plan.templateIds = (
			await db
				.select({ id: templates.id })
				.from(templates)
				.where(inArray(templates.ownerOrgId, orgIds))
		).map((t) => t.id);
		if (plan.templateIds.length)
			plan.jobInputs = (
				await db
					.select({ p: templateModelJobs.inputPath })
					.from(templateModelJobs)
					.where(inArray(templateModelJobs.templateId, plan.templateIds))
			).map((j) => j.p);
		if (plan.templateIds.length)
			plan.designIds = (
				await db
					.select({ id: colorDesigns.id })
					.from(colorDesigns)
					.where(inArray(colorDesigns.templateId, plan.templateIds))
			).map((d) => d.id);
	}
	return plan;
}

/**
 * Delete the kit copies owned by these workspaces (their child rows cascade). Needed because
 * migration 0007 added `templates.owner_org_id` without ON DELETE CASCADE, so deleting the
 * workspace row alone fails on the foreign key. Call after `repointBuildsOffTemplates`.
 *
 * Only builds of the doomed workspaces (`doomedOrgIds`) are deleted; they go with their workspace
 * and must go first because builds.template_id has no ON DELETE. A build of a SURVIVING workspace
 * that still uses a copy (the repoint skips copies with no resolvable base: legacy data) is moved to
 * the default built-in kit; if there is none, nothing is deleted and the call throws 409.
 */
export async function deleteOwnedTemplates(
	tx: DbOrTx,
	templateIds: string[],
	doomedOrgIds: string[]
): Promise<void> {
	if (!templateIds.length) return;
	if (doomedOrgIds.length)
		await tx
			.delete(builds)
			.where(
				and(inArray(builds.templateId, templateIds), inArray(builds.organizationId, doomedOrgIds))
			);
	const survivors = await tx
		.select({ id: builds.id })
		.from(builds)
		.where(inArray(builds.templateId, templateIds));
	if (survivors.length) {
		const fallback = await first(
			tx
				.select({ id: templates.id })
				.from(templates)
				.where(and(isNull(templates.ownerOrgId), notInArray(templates.id, templateIds)))
				.orderBy(asc(templates.createdAt), asc(templates.name))
				.limit(1)
		);
		if (!fallback)
			throw new ApiError(
				409,
				'Other teams still use this kit copy and there is no built-in kit to move them to, so nothing was deleted.'
			);
		await tx
			.update(builds)
			.set({ templateId: fallback.id })
			.where(inArray(builds.templateId, templateIds));
	}
	await tx.delete(templates).where(inArray(templates.id, templateIds));
}

/** Remove the planned files. Never throws for files that are already gone. */
export async function removePlannedFiles(plan: FilePlan): Promise<void> {
	for (const f of plan.files) await unlink(f).catch(() => {});
	for (const d of plan.dirs) await rm(d, { recursive: true, force: true }).catch(() => {});
	for (const j of plan.jobInputs) if (insideUploads(j)) await unlink(j).catch(() => {});
	for (const t of plan.templateIds) await removeTemplateFiles(t).catch(() => {});
	for (const d of plan.designIds) await removeSnapshot(d).catch(() => {});
}

// ---- shared by account deletion, leaving a team and deleting a team

/** Who inherits what a leaving member created: another owner, else the longest-standing member. */
export async function pickHeir(
	tx: DbOrTx,
	orgId: string,
	leavingUserId: string
): Promise<string | undefined> {
	const rows = (
		await tx
			.select({ userId: member.userId, role: member.role })
			.from(member)
			.where(eq(member.organizationId, orgId))
			.orderBy(asc(member.createdAt), asc(member.id))
	).filter((r) => r.userId !== leavingUserId);
	return (rows.find((r) => normalizeRole(r.role) === 'owner') ?? rows[0])?.userId;
}

/**
 * Builds a user created that stay behind (`builds.created_by` has no ON DELETE rule) move to an
 * heir: `heirOf` names one per workspace, anything else falls back to `pickHeir`. `scope` narrows
 * which workspaces. Returns the builds nobody can inherit (the caller deletes them). Call inside
 * the caller's transaction.
 */
export async function reassignCreatedBuilds(
	tx: DbOrTx,
	userId: string,
	scope: SQL | undefined,
	heirOf: Map<string, string> = new Map()
): Promise<string[]> {
	const orphanIds: string[] = [];
	const stay = await tx
		.select({ id: builds.id, orgId: builds.organizationId })
		.from(builds)
		.where(and(eq(builds.createdBy, userId), eq(builds.kind, 'build'), scope));
	for (const b of stay) {
		const heir = heirOf.get(b.orgId) ?? (await pickHeir(tx, b.orgId, userId));
		if (heir) await tx.update(builds).set({ createdBy: heir }).where(eq(builds.id, b.id));
		else orphanIds.push(b.id);
	}
	return orphanIds;
}

/**
 * Delete whole workspaces: the rows (builds with plates, runs, activity and photo rows; printers
 * and their encrypted secrets; invitations; memberships; custom filaments; settings; kit copies
 * with their designs) and, with `extraBuildIds`, single builds that go with them. Returns the
 * plan of files to remove AFTER the caller's transaction commits (`removePlannedFiles`).
 * Call inside the caller's transaction.
 */
export async function deleteWorkspaceRows(
	tx: DbOrTx,
	orgIds: string[],
	extraBuildIds: string[] = []
): Promise<FilePlan> {
	// Files must be listed while the rows still exist.
	const plan = await planFiles(tx, { orgIds, buildIds: extraBuildIds });
	await repointBuildsOffTemplates(tx, plan.templateIds);
	await deleteOwnedTemplates(tx, plan.templateIds, orgIds);
	if (extraBuildIds.length) await tx.delete(builds).where(inArray(builds.id, extraBuildIds));
	if (orgIds.length) await tx.delete(organization).where(inArray(organization.id, orgIds));
	return plan;
}

// ---- deletion

export interface WorkspaceFate {
	orgId: string;
	name: string;
	/** `personal`: deleted with the account. `delete`: a chapter only this user belongs to. `leave`: others stay. `blocked`: sole owner of a chapter with other members. */
	fate: 'personal' | 'delete' | 'leave' | 'blocked';
	/** Who inherits the builds the user created (leave only). */
	heirId?: string;
}

/** What deleting the account would do to each workspace the user belongs to (read-only). */
export async function planAccountDeletion(db: DbOrTx, userId: string): Promise<WorkspaceFate[]> {
	const mine = await db
		.select({
			orgId: organization.id,
			name: organization.name,
			metadata: organization.metadata,
			role: member.role
		})
		.from(member)
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.where(eq(member.userId, userId))
		.orderBy(asc(organization.name), asc(organization.id));
	const out: WorkspaceFate[] = [];
	for (const m of mine) {
		const meta = parseMetadata(m.metadata);
		if (meta.personal === true && meta.userId === userId) {
			out.push({ orgId: m.orgId, name: m.name, fate: 'personal' });
			continue;
		}
		const others = (
			await db
				.select({ userId: member.userId, role: member.role })
				.from(member)
				.where(eq(member.organizationId, m.orgId))
				.orderBy(asc(member.createdAt), asc(member.id))
		).filter((o) => o.userId !== userId);
		if (!others.length) {
			out.push({ orgId: m.orgId, name: m.name, fate: 'delete' });
			continue;
		}
		const heir = others.find((o) => normalizeRole(o.role) === 'owner');
		if (normalizeRole(m.role) === 'owner' && !heir) {
			out.push({ orgId: m.orgId, name: m.name, fate: 'blocked' });
			continue;
		}
		out.push({ orgId: m.orgId, name: m.name, fate: 'leave', heirId: (heir ?? others[0]).userId });
	}
	return out;
}

async function countOwners(tx: DbOrTx, orgId: string): Promise<number> {
	return (
		await tx.select({ role: member.role }).from(member).where(eq(member.organizationId, orgId))
	).filter((m) => normalizeRole(m.role) === 'owner').length;
}

/**
 * Take the per-team advisory lock (`team:<id>`, ids sorted) of every team (not the personal
 * workspace) the user belongs to, then lock those teams' member rows. Returns the ids.
 */
async function lockTeamsOf(tx: DbOrTx, userId: string): Promise<string[]> {
	const mine = await tx
		.select({ id: organization.id, metadata: organization.metadata })
		.from(member)
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.where(eq(member.userId, userId));
	const ids = mine
		.filter((o) => parseMetadata(o.metadata).personal !== true)
		.map((o) => o.id)
		.sort();
	for (const id of ids) await advisoryLock(tx, 'team:' + id);
	if (ids.length)
		await tx
			.select({ id: member.id })
			.from(member)
			.where(inArray(member.organizationId, ids))
			.orderBy(asc(member.id))
			.for('update');
	return ids;
}

/** Refusal that carries a machine-readable code (`last_admin`, `only_account`). */
export class AccountDeletionError extends ApiError {
	constructor(
		message: string,
		public code: 'last_admin' | 'only_account'
	) {
		super(409, message);
	}
}

export const LAST_ADMIN_MESSAGE =
	'You are the only site admin. Another account must become a site admin before you can delete yours.';
export const ONLY_ACCOUNT_MESSAGE =
	'This is the only account on the server, so it cannot be deleted. To start over, remove the data directory.';

/** Why the account may not be deleted for site-wide reasons, or null. */
export async function siteBlock(db: DbOrTx, userId: string): Promise<AccountDeletionError | null> {
	const all = await db
		.select({ id: user.id, email: user.email, emailVerified: user.emailVerified })
		.from(user)
		.where(eq(user.isDemo, false));
	const me = all.find((x) => x.id === userId);
	if (!me) return null;
	const others = all.filter((x) => x.id !== userId);
	if (!others.length) return new AccountDeletionError(ONLY_ACCOUNT_MESSAGE, 'only_account');
	if (await isSiteAdmin(db, me)) {
		let other = false;
		for (const o of others)
			if (await isSiteAdmin(db, o)) {
				other = true;
				break;
			}
		if (!other) return new AccountDeletionError(LAST_ADMIN_MESSAGE, 'last_admin');
	}
	return null;
}

export function blockedMessage(names: string[]): string {
	return names.length === 1
		? `Make someone else an owner of ${names[0]} first`
		: `Make someone else an owner of ${names.join(', ')} first`;
}

export interface DeletionResult {
	deletedWorkspaces: string[];
	leftChapters: string[];
}

/**
 * Delete a user and what belongs only to them (see the file header). One transaction; the files
 * go afterwards. Throws `ApiError(409)` and changes nothing when the user is the sole owner of a
 * chapter that has other members. The caller has already checked who is asking (typed email,
 * fresh sign-in).
 */
export async function deleteAccount(
	db: Db,
	userId: string,
	opts: { demo?: boolean } = {}
): Promise<DeletionResult> {
	let plan = emptyPlan();
	const result: DeletionResult = { deletedWorkspaces: [], leftChapters: [] };
	let designIds: string[] = [];

	await db.transaction(async (tx) => {
		const u = await first(tx.select().from(user).where(eq(user.id, userId)));
		if (!u) throw new ApiError(404, 'Not found');
		// The demo path only ever deletes demo users (checked on the row, never trusted from the caller),
		// and a demo is never a site admin, so it skips the site-wide checks and their lock.
		if (opts.demo) {
			if (!u.isDemo) throw new ApiError(403, 'Not a demo account');
		} else {
			// Same lock as granting/revoking site admins: the last-admin check reads the whole admin set.
			await advisoryLock(tx, 'site-admins');
			const site = await siteBlock(tx, userId);
			if (site) throw site;
		}
		// Lock every team the user is in (sorted ids, after `site-admins`: the one lock order), and
		// its member rows, so the heirs and the "sole owner" decision below are made on settled data
		// (leaving, removing and role changes take the same per-team lock in team-exit.ts).
		const teamIds = await lockTeamsOf(tx, userId);
		const ownersBefore = new Map<string, number>();
		for (const id of teamIds) ownersBefore.set(id, await countOwners(tx, id));
		const fates = await planAccountDeletion(tx, userId);
		const blocked = fates.filter((f) => f.fate === 'blocked').map((f) => f.name);
		if (blocked.length) throw new ApiError(409, blockedMessage(blocked));

		const doomed = fates.filter((f) => f.fate === 'personal' || f.fate === 'delete');
		const leaving = fates.filter((f) => f.fate === 'leave');
		result.deletedWorkspaces = doomed.map((f) => f.name);
		result.leftChapters = leaving.map((f) => f.name);

		// Studio drafts are the user's own sandbox, wherever they were made.
		const myDrafts = (
			await tx
				.select({ id: builds.id })
				.from(builds)
				.where(and(eq(builds.createdBy, userId), eq(builds.kind, 'draft')))
		).map((b) => b.id);
		// Builds that stay need a new creator; one with nobody to inherit it is removed.
		const orphanIds = await reassignCreatedBuilds(
			tx,
			userId,
			doomed.length
				? notInArray(
						builds.organizationId,
						doomed.map((f) => f.orgId)
					)
				: undefined,
			new Map(leaving.map((f) => [f.orgId, f.heirId!]))
		);

		designIds = (
			await tx
				.select({ id: colorDesigns.id })
				.from(colorDesigns)
				.where(eq(colorDesigns.authorUserId, userId))
		).map((d) => d.id);
		plan = await deleteWorkspaceRows(
			tx,
			doomed.map((f) => f.orgId),
			[...myDrafts, ...orphanIds]
		);
		if (designIds.length)
			await tx.delete(colorDesigns).where(eq(colorDesigns.authorUserId, userId));

		const email = u.email.trim().toLowerCase();
		await tx
			.delete(invitation)
			.where(or(eq(invitation.inviterId, userId), sql`lower(${invitation.email}) = ${email}`));
		// Better Auth keeps the address (or a token naming it) as the identifier.
		await tx
			.delete(verification)
			.where(
				or(
					sql`strpos(lower(${verification.identifier}), ${email}) > 0`,
					like(verification.identifier, `%${userId}%`)
				)
			);
		// Sessions, OAuth links and remaining memberships follow by ON DELETE CASCADE.
		await tx.delete(user).where(eq(user.id, userId));
		// A team that stays and had an owner still has one (else the transaction rolls back).
		for (const f of leaving)
			if ((ownersBefore.get(f.orgId) ?? 0) > 0 && (await countOwners(tx, f.orgId)) === 0)
				throw new Error('team would be left without an owner');
	});

	// Builds were deleted without a build event: drop the workspace Stats cache.
	noteWorkspaceChange();
	await removePlannedFiles(plan);
	for (const d of designIds) await removeSnapshot(d);
	return result;
}

// ---- export

/** Largest export we build in memory, in bytes of JSON. */
export const MAX_EXPORT_BYTES = 25 * 1024 * 1024;

/**
 * The user's data as one JSON document: profile, memberships, saved designs and the builds in
 * their personal workspace (the build view minus kit data; photos by file name only).
 */
export async function exportAccountData(db: DbOrTx, userId: string): Promise<string> {
	const u = await first(db.select().from(user).where(eq(user.id, userId)));
	if (!u) throw new ApiError(404, 'Not found');
	const orgs = await db
		.select({
			id: organization.id,
			name: organization.name,
			slug: organization.slug,
			role: member.role,
			metadata: organization.metadata,
			joinedAt: member.createdAt
		})
		.from(member)
		.innerJoin(organization, eq(organization.id, member.organizationId))
		.where(eq(member.userId, userId))
		.orderBy(asc(organization.name), asc(organization.id));
	const mine = orgs.find((o) => {
		const m = parseMetadata(o.metadata);
		return m.personal === true && m.userId === userId;
	});

	const buildRows = mine
		? await db
				.select({ id: builds.id, kind: builds.kind })
				.from(builds)
				.where(eq(builds.organizationId, mine.id))
				.orderBy(asc(builds.createdAt), asc(builds.id))
		: [];
	const files = new Map<string, string>();
	if (buildRows.length)
		for (const p of await db
			.select({ id: buildPhotos.id, path: buildPhotos.path })
			.from(buildPhotos)
			.where(
				inArray(
					buildPhotos.buildId,
					buildRows.map((b) => b.id)
				)
			))
			files.set(p.id, basename(p.path));

	const exportedBuilds = [];
	for (const b of buildRows) {
		const v = await loadBuildViewPinned(db, b.id, userId);
		if (!v) continue;
		exportedBuilds.push({
			kind: b.kind,
			build: v.build,
			filaments: v.filaments,
			variantChoices: v.variantChoices,
			state: v.state,
			plates: v.plates,
			customPieces: v.customPieces,
			skippedParts: v.skipped.map((x) => x.slug),
			runs: v.runs,
			activity: v.activity,
			assembly: v.assembly,
			handoff: v.handoff,
			printer: v.printer,
			photos: v.photos.map((p) => ({
				fileName: files.get(p.id) ?? null,
				kind: p.kind,
				caption: p.caption,
				createdAt: p.createdAt
			}))
		});
	}

	const designs = await db
		.select({
			name: colorDesigns.name,
			roles: colorDesigns.roles,
			partRoles: colorDesigns.partRoles,
			isPublic: colorDesigns.isPublic,
			createdAt: colorDesigns.createdAt
		})
		.from(colorDesigns)
		.where(eq(colorDesigns.authorUserId, userId));
	const filamentsOwn = mine
		? await db
				.select({
					brand: customFilaments.brand,
					material: customFilaments.material,
					colorName: customFilaments.colorName,
					hex: customFilaments.hex
				})
				.from(customFilaments)
				.where(eq(customFilaments.organizationId, mine.id))
		: [];

	// Saved custom parts of every workspace the user belongs to (per-plate summaries; no files exist).
	const customPieces = [];
	for (const o of orgs) {
		const rows = await db
			.select()
			.from(workspaceCustomPieces)
			.where(eq(workspaceCustomPieces.organizationId, o.id))
			.orderBy(asc(workspaceCustomPieces.createdAt), asc(workspaceCustomPieces.id));
		if (!rows.length) continue;
		customPieces.push({
			workspace: o.id === mine?.id ? 'My builds' : o.name,
			parts: rows.map((r) => ({
				name: r.name,
				fileName: r.fileName,
				sliced: r.sliced,
				replaces: r.replaces,
				plates: r.plates.map((p) => ({
					name: p.name,
					estSeconds: p.estSeconds,
					grams: p.grams,
					filamentGrams: p.filamentGrams,
					role: p.role,
					runs: p.runs
				})),
				isDefault: r.isDefault
			}))
		});
	}

	const json = JSON.stringify(
		{
			exportedAt: new Date().toISOString(),
			profile: {
				id: u.id,
				name: u.name,
				email: u.email,
				emailVerified: u.emailVerified,
				createdAt: u.createdAt
			},
			memberships: orgs.map((o) => ({
				name: o.id === mine?.id ? 'My builds' : o.name,
				slug: o.slug,
				role: normalizeRole(o.role),
				personal: o.id === mine?.id,
				joinedAt: o.joinedAt
			})),
			savedDesigns: designs,
			customFilaments: filamentsOwn,
			customPieces,
			builds: exportedBuilds
		},
		null,
		2
	);
	if (Buffer.byteLength(json) > MAX_EXPORT_BYTES)
		throw new ApiError(413, 'Your data is too large to export in one file. Ask the admin.');
	return json;
}
