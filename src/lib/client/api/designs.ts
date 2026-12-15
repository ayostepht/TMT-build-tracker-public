import type {
	ApplyMode,
	ApplyPreview,
	KeptStockSlot,
	SkippedSlot
} from '#lib/domain/design-apply.ts';
import { b, call } from './core.ts';

// ---- Design tab and shareable designs

export interface DesignRoleInput {
	key?: string;
	name: string;
	material: string;
	hex: string;
}

/** A slot's filament as a palette writes it. */
export interface PaletteSlotInput {
	name: string;
	material: string;
	hex: string;
}

/**
 * Edit a build's colors in one call: move parts between slots, add a slot, apply a palette (`reset`: unlocked
 * parts go back to their kit slot, locked ones keep their color), "Lock part color" on/off, or remove a slot
 * (`replaceWith` is required while parts use it; `removeRoles` drops unused ones, e.g. Undo of an auto-added slot).
 */
export const setBuildDesign = (
	id: string,
	patch: {
		partRoles?: Record<string, string>;
		addRole?: DesignRoleInput;
		palette?: { label: string; slots: Record<string, PaletteSlotInput>; reset?: boolean };
		lock?: { slugs: string[]; locked: boolean };
		removeRole?: string;
		replaceWith?: string;
		removeRoles?: string[];
		/** Needed with `palette.reset` on a build that has started printing (else 409 `build-started`). */
		confirm?: boolean;
	}
) => call('PATCH', `${b(id)}/design`, patch);

export const createDesign = (input: { buildId: string; name: string }) =>
	call<{ id: string; slug: string }>('POST', '/api/designs', input);

export const deleteDesign = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}`);

export interface DesignListItem {
	id: string;
	name: string;
	authorName?: string | null;
	mine: boolean;
	roles: { key: string; hex: string }[];
}

/** Saved and shared designs that fit a kit template. */
export const listDesigns = (templateId: string) =>
	call<{ designs: DesignListItem[] }>(
		'GET',
		`/api/designs?templateId=${encodeURIComponent(templateId)}`
	);

export interface ApplyDesignResult {
	/** Slots whose filament changed ("Colors only"). */
	changed?: number;
	skipped?: SkippedSlot[];
	keptStock?: KeptStockSlot[];
}

/**
 * Apply a saved design to a build. A build that has started needs `mode` (else `ApiError` 409 code
 * 'build-started'); `full` there also needs `confirm`.
 */
export const applyDesign = (
	id: string,
	buildId: string,
	opts: { mode?: ApplyMode; confirm?: boolean } = {}
) =>
	call<ApplyDesignResult>('POST', `/api/designs/${encodeURIComponent(id)}/apply`, {
		buildId,
		...opts
	});

/** Dry run for the started-build dialog: what "Colors only" would do, whether full is allowed. Writes nothing. */
export const previewApplyDesign = (id: string, buildId: string) =>
	call<ApplyPreview>('POST', `/api/designs/${encodeURIComponent(id)}/apply`, {
		buildId,
		dryRun: true
	});

/** Upload the PNG preview of a design you wrote (up to 2 MB). */
export async function uploadDesignSnapshot(id: string, png: Blob): Promise<void> {
	const res = await fetch(`/api/designs/${encodeURIComponent(id)}/snapshot`, {
		method: 'PUT',
		headers: { 'content-type': 'image/png' },
		body: png
	});
	if (!res.ok) {
		let msg = `Request failed (${res.status})`;
		try {
			msg = ((await res.json()) as { error?: string }).error ?? msg;
		} catch {
			/* non-JSON error body */
		}
		throw new Error(msg);
	}
}
