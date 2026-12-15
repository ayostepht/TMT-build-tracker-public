import { b, call } from './core.ts';

// ---- setup wizard

/** Remember the setup step (1 to 5) a build is on; null = setup finished. */
export const setSetupStep = (buildId: string, step: number | null) =>
	call('PATCH', `${b(buildId)}/setup`, { step });

/** Step 1: `own: true` points the build at a workspace-owned copy of its kit (for your own files). */
export const chooseTemplate = (buildId: string, own: boolean) =>
	call<{ templateId: string }>('POST', `${b(buildId)}/template`, { own });

/** Studio draft → tracked build. The draft keeps its design, variants, printer, plates and files. */
export const promoteDraft = (buildId: string) => call('POST', `${b(buildId)}/promote`);
