// Browser side of a workspace's custom filaments.
import { ApiError, call as baseCall } from './api/core.ts';
import type { CustomFilament, CustomFilamentInput } from '#lib/domain/custom-filaments.ts';

/** A 409 whose body names the existing filament (`existingId`). */
export class DuplicateError extends ApiError {
	existingId: string;
	constructor(
		message: string,
		existingId: string,
		status = 409,
		body: Record<string, unknown> = {}
	) {
		super(message, status, body);
		this.name = 'DuplicateError';
		this.existingId = existingId;
	}
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
	try {
		return await baseCall<T>(method, url, body);
	} catch (e) {
		if (e instanceof ApiError && e.status === 409 && e.body.existingId)
			throw new DuplicateError(
				typeof e.body.error === 'string' ? e.message : 'Already exists',
				String(e.body.existingId),
				e.status,
				e.body
			);
		throw e;
	}
}

export const listCustomFilaments = (organizationId: string) =>
	call<{ filaments: CustomFilament[] }>(
		'GET',
		`/api/filaments/custom?organizationId=${encodeURIComponent(organizationId)}`
	).then((r) => r.filaments);

export const createCustomFilament = (organizationId: string, input: CustomFilamentInput) =>
	call<{ filament: CustomFilament }>('POST', '/api/filaments/custom', {
		organizationId,
		...input
	}).then((r) => r.filament);

export const updateCustomFilament = (id: string, input: CustomFilamentInput) =>
	call<{ filament: CustomFilament }>(
		'PATCH',
		`/api/filaments/custom/${encodeURIComponent(id)}`,
		input
	).then((r) => r.filament);

export const deleteCustomFilament = (id: string) =>
	call<object>('DELETE', `/api/filaments/custom/${encodeURIComponent(id)}`);
