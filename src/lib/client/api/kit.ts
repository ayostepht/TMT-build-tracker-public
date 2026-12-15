import { call, tpl } from './core.ts';

// ---- kit status (any signed-in user)

export const getKitStatus = (templateId: string) =>
	call<{ status: import('#lib/domain/kit-import.ts').KitStatusDto; canImport: boolean }>(
		'GET',
		`${tpl(templateId)}/kit-status`
	);
