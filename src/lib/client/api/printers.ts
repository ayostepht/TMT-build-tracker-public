import type { StockEntry } from '#lib/domain/plan-input.ts';
import type { PlanUnit } from '#lib/domain/planner.ts';
import type { PrinterSchedule } from '#lib/domain/schedule-windows.ts';
import type { ConnectionOptionView } from '#lib/printers/connection-options.ts';
import type {
	PrinterExpectedView,
	PrinterJobView,
	PrinterKind,
	PrinterPublic,
	PrinterStatus
} from '#lib/printers/status.ts';
import type { PartialSplitBody } from './builds.ts';
import { b, call } from './core.ts';

// ---- printers (milestone 7)

export interface PrinterInput {
	organizationId?: string;
	name?: string;
	kind?: PrinterKind;
	catalogId?: string | null;
	enabled?: boolean;
	cameraEnabled?: boolean;
	/** Only the fields typed; blank clears a stored value, omitted keeps it. */
	secrets?: Record<string, string>;
}
export interface OrgSettingsDto {
	autoLogPrints: boolean;
}

export const listPrinters = (org: string) =>
	call<{
		printers: PrinterPublic[];
		jobs: PrinterJobView[];
		canEdit: boolean;
		autoLogPrints: boolean;
		/** Editors: builds a running job can be linked to, and pending "Confirm X is printing" suggestions. */
		builds: { id: string; name: string }[];
		expected: PrinterExpectedView[];
	}>('GET', `/api/printers?org=${encodeURIComponent(org)}`);
export interface PrinterWorkspace {
	id: string;
	slug: string;
	name: string;
	personal: boolean;
	canEdit: boolean;
	printers: PrinterPublic[];
}
/** Printers of every workspace the user belongs to; `first` (a workspace id) leads. */
export const listMyPrinters = (first?: string) =>
	call<{ workspaces: PrinterWorkspace[] }>(
		'GET',
		`/api/printers/mine${first ? `?first=${encodeURIComponent(first)}` : ''}`
	);
/** The ways a printer can be added. */
export const getPrinterOptions = () =>
	call<{ connectionOptions: ConnectionOptionView[] }>('GET', '/api/printers/options');
export const addPrinter = (org: string, input: PrinterInput) =>
	call<{ printer: PrinterPublic }>('POST', '/api/printers', { ...input, organizationId: org });
export const updatePrinter = (id: string, input: PrinterInput) =>
	call<{ printer: PrinterPublic }>('PATCH', `/api/printers/${encodeURIComponent(id)}`, input);
export const removePrinter = (id: string) =>
	call('DELETE', `/api/printers/${encodeURIComponent(id)}`);
export const testPrinter = (org: string, input: PrinterInput & { id?: string }) =>
	call<{ connected: boolean; status: PrinterStatus | null; message?: string }>(
		'POST',
		'/api/printers/test',
		{ ...input, organizationId: org }
	);
export interface CameraInfo {
	supported: boolean;
	enabled: boolean;
	available: boolean;
	origin: 'default' | 'moonraker' | 'octoprint' | null;
}
export const printerCameraInfo = (printerId: string) =>
	call<CameraInfo>('GET', `/api/printers/${encodeURIComponent(printerId)}/camera`);
export const testPrinterCamera = (org: string, input: PrinterInput & { id?: string }) =>
	call<{ works: boolean; message?: string; image?: string; origin?: string }>(
		'POST',
		'/api/printers/camera-test',
		{ ...input, organizationId: org }
	);
export const putPrinterSchedule = (printerId: string, schedule: PrinterSchedule | null) =>
	call<{ schedule: PrinterSchedule | null }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule`,
		{ schedule }
	);
/**
 * Print planner: change one calendar date ('YYYY-MM-DD', in the printer's schedule zone) without resending
 * the schedule. `windows` [] = away all day, a list replaces that date's weekly windows, `null` removes the
 * override. `tz` is only needed for a printer with no schedule yet. `applyToAll` repeats it on every printer
 * in the workspace; `changed` lists the printer ids that changed, `skipped` those that could not take it
 * (no schedule and no `tz`). `schedule` is the addressed printer's schedule afterwards.
 */
export const putScheduleOverride = (
	printerId: string,
	body: {
		date: string;
		windows: { start: string; end: string }[] | null;
		tz?: string;
		applyToAll?: boolean;
	}
) =>
	call<{ schedule: PrinterSchedule | null; changed: string[]; skipped: string[] }>(
		'PUT',
		`/api/printers/${encodeURIComponent(printerId)}/schedule/override`,
		body
	);
/**
 * Print planner, one shared plan per workspace: the plan units of the workspace's other active builds
 * (`exclude` = the build whose plan this is) with the priority order. `selfPriority` is where `exclude`
 * stands (0 = first); `truncated` says later builds were left out (the server's caps).
 */
export const getWorkspacePlanUnits = (orgId: string, exclude: string) =>
	call<{
		units: PlanUnit[];
		selfPriority: number;
		order: { id: string; name: string; self: boolean }[];
		truncated: boolean;
		stock: StockEntry[];
	}>(
		'GET',
		`/api/workspaces/${encodeURIComponent(orgId)}/plan-units?exclude=${encodeURIComponent(exclude)}`
	);
/** Print planner: save the builds' priority order (build ids, first = gets the printers first). Editors. */
export const putPlanOrder = (orgId: string, order: string[]) =>
	call<{ order: string[] }>('PUT', `/api/workspaces/${encodeURIComponent(orgId)}/plan-order`, {
		order
	});
export const buildPrinterJobs = (buildId: string) =>
	call<{
		organizationId: string;
		jobs: PrinterJobView[];
		printers: PrinterPublic[];
		expected: PrinterExpectedView[];
	}>('GET', `${b(buildId)}/printer-jobs`);
export const jobAction = (
	jobId: string,
	body:
		| {
				action: 'link';
				buildId: string;
				plateNumber: number;
				partSlugs?: string[];
				/** With exactly one slug in `partSlugs`: only these pieces of that part are on the print. */
				comps?: number[];
				/**
				 * The tires ("How many tires in this print?"): the first this many pieces still to print; the
				 * server resolves them. Instead of `comps`; refused once the job's print is logged.
				 */
				count?: number;
		  }
		| { action: 'unlink' | 'dismiss' }
		| {
				action: 'confirm';
				result?: 'Success' | 'Failed' | 'Partial';
				/** With result Partial: which parts printed OK and the grams of each half (see `PartialSplitBody`). */
				split?: PartialSplitBody;
				grams?: number | null;
				hours?: number | null;
				note?: string;
				/** The tires: how many pieces this print covered (the server resolves the first ones still to print). */
				count?: number;
		  }
) =>
	call<{ runId?: string; runIds?: string[] }>(
		'POST',
		`/api/printers/jobs/${encodeURIComponent(jobId)}`,
		body
	);

export const getOrgSettings = (org: string) =>
	call<{ settings: OrgSettingsDto; canEdit: boolean }>(
		'GET',
		`/api/printers/settings?org=${encodeURIComponent(org)}`
	);
export const saveOrgSettings = (org: string, patch: Partial<OrgSettingsDto>) =>
	call<{ settings: OrgSettingsDto }>('PUT', '/api/printers/settings', {
		...patch,
		organizationId: org
	});
export const expectOnPrinter = (
	printerId: string,
	buildId: string,
	plateNumber: number,
	partSlugs?: string[],
	/** "Print some pieces…": only these pieces of the single part in `partSlugs`. */
	comps?: number[]
) =>
	call<{ manual?: boolean; printer?: { id: string; name: string } }>(
		'POST',
		`/api/printers/${encodeURIComponent(printerId)}/expect`,
		{ buildId, plateNumber, partSlugs, comps }
	);
