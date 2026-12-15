import { b, call } from './core.ts';

// ---- assembly, handoff, photos (milestone 6)

/** Tick/untick an assembly item (step key, `<step>:check:<key>` or `<step>:hw:<name>`) or set its note. */
export const setAssemblyItem = (
	id: string,
	itemKey: string,
	patch: { done?: boolean; note?: string }
) => call('PATCH', `${b(id)}/assembly`, { itemKey, ...patch });

export interface HandoffInput {
	recipientName?: string | null;
	organization?: string | null;
	contact?: string | null;
	handedOffOn?: string | null;
	location?: string | null;
	notes?: string;
	safetyChecked?: boolean;
}
export const saveHandoff = (id: string, input: HandoffInput) =>
	call('PATCH', `${b(id)}/handoff`, input);
export const markHandedOff = (id: string, input: HandoffInput = {}) =>
	call('POST', `${b(id)}/handoff`, input);

export const photoUrl = (id: string, photoId: string, thumb = false) =>
	`${b(id)}/photos/${encodeURIComponent(photoId)}${thumb ? '?thumb=1' : ''}`;
export async function uploadPhoto(
	id: string,
	photo: {
		kind: 'progress' | 'finished' | 'handoff';
		file: Blob;
		thumb: Blob | null;
		width: number;
		height: number;
		caption?: string;
	}
): Promise<string> {
	const form = new FormData();
	form.set('kind', photo.kind);
	form.set('caption', photo.caption ?? '');
	form.set('width', String(photo.width));
	form.set('height', String(photo.height));
	form.set('file', photo.file, 'photo');
	if (photo.thumb) form.set('thumb', photo.thumb, 'thumb');
	const res = await fetch(`${b(id)}/photos`, { method: 'POST', body: form });
	let data: { error?: string; id?: string } = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	if (!res.ok || !data.id) throw new Error(data.error ?? `Upload failed (${res.status})`);
	return data.id;
}
export const deletePhoto = (id: string, photoId: string) =>
	call('DELETE', `${b(id)}/photos/${encodeURIComponent(photoId)}`);
