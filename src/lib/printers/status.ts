/** Printer integration types shared by server and browser. No Node imports. */
import type { PrinterSchedule } from '#lib/domain/schedule-windows.ts';
import type { PrinterPlannerDefaults } from './planner-defaults.ts';

export const PRINTER_KINDS = ['elegoo-sdcp', 'moonraker', 'octoprint', 'manual'] as const;
export type PrinterKind = (typeof PRINTER_KINDS)[number];

/** Stored in `printers.host` for a manual (not connected) printer: not an address, never dialled. */
export const MANUAL_HOST_PLACEHOLDER = 'manual';

const SHARE_LINK_FIELD: SecretField = {
	key: 'shareLink',
	label: 'OctoEverywhere shared link',
	secret: true,
	hint: "Reaches the printer through OctoEverywhere's existing connection. Required: the app never connects to a printer's own address."
};

export const PRINTER_KIND_INFO: Record<
	PrinterKind,
	{ label: string; secrets: SecretField[]; hint: string }
> = {
	'elegoo-sdcp': {
		label: 'Elegoo (SDCP)',
		secrets: [
			{
				key: 'mainboardId',
				label: 'Mainboard ID (optional)',
				secret: false,
				hint: 'Learned from the printer; fill in only if status stays empty.'
			},
			SHARE_LINK_FIELD
		],
		hint: 'Centauri Carbon and other SDCP printers. Read-only status over WebSocket, through OctoEverywhere.'
	},
	moonraker: {
		label: 'Klipper (Moonraker)',
		secrets: [{ key: 'apiKey', label: 'API key (optional)', secret: true }, SHARE_LINK_FIELD],
		hint: 'Moonraker through an OctoEverywhere shared link.'
	},
	octoprint: {
		label: 'OctoPrint',
		secrets: [{ key: 'apiKey', label: 'API key', secret: true }, SHARE_LINK_FIELD],
		hint: 'OctoPrint REST API through an OctoEverywhere shared link; create an application key in its settings.'
	},
	manual: {
		label: 'Not connected',
		secrets: [],
		hint: 'No connection: log what is on this printer by hand.'
	}
};

export interface SecretField {
	key: string;
	label: string;
	/** Secret values are write-only: never returned to the browser. */
	secret: boolean;
	hint?: string;
}

export const PRINTER_STATES = [
	'idle',
	'printing',
	'paused',
	'done',
	'failed',
	'offline',
	'error'
] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];

export interface PrinterFilament {
	slot: string;
	color?: string;
	type?: string;
}

/** What every adapter reports, whatever the protocol. */
export interface PrinterStatus {
	state: PrinterState;
	/** 0-100 */
	progress: number | null;
	layer?: number;
	totalLayers?: number;
	fileName?: string;
	elapsedSec?: number;
	remainingSec?: number;
	nozzleC?: number;
	bedC?: number;
	chamberC?: number;
	filaments?: PrinterFilament[];
	/** Print was stopped by the user rather than failing. */
	cancelled?: boolean;
	/** Short error text when state is 'error' or 'offline'. */
	message?: string;
	/** Protocol detail for debugging (never secrets). */
	raw?: Record<string, unknown>;
}

export const OFFLINE: PrinterStatus = { state: 'offline', progress: null };

export const ACTIVE_STATES: readonly PrinterState[] = ['printing', 'paused'];

/** A printer as the browser sees it. Secrets never appear, only whether they are set. */
export interface PrinterPublic {
	id: string;
	organizationId: string;
	name: string;
	kind: PrinterKind;
	host: string;
	catalogId: string | null;
	enabled: boolean;
	/** Camera on or off (default on). */
	cameraEnabled: boolean;
	lastSeenAt: string | null;
	status: PrinterStatus | null;
	/** Names of stored secret fields that are set (values are never sent). */
	secretsSet: string[];
	/** Non-secret identifiers (serial, mainboard id). */
	identifiers: Record<string, string>;
	/** How it is reached: an OctoEverywhere shared link, or `manual` (never dialled). */
	connection: 'link' | 'manual';
	/** Why this printer cannot be reached (e.g. an old row with no link); null when it can. */
	blocked: string | null;
	/** Print planner inputs: the saved schedule (null = none set) and what the catalog model implies. */
	planner: { schedule: PrinterSchedule | null; defaults: PrinterPlannerDefaults };
}

export interface PrinterJobView {
	id: string;
	printerId: string;
	printerName: string;
	buildId: string | null;
	plateNumber: number | null;
	partSlugs: string[] | null;
	/** Pieces of the job's single part that are on this print ("Print some pieces…"); null = the whole part(s). */
	comps?: number[] | null;
	fileName: string;
	status: 'printing' | 'paused' | 'done' | 'failed' | 'cancelled' | 'unseen';
	progress: number | null;
	startedAt: string | null;
	finishedAt: string | null;
	runId: string | null;
	/** Finished, linked to a plate and not logged yet: show "Confirm print log". */
	pendingConfirm: boolean;
}

/** Maker-facing words for a job's state. */
export const JOB_STATUS_LABEL: Record<PrinterJobView['status'], string> = {
	printing: 'Printing',
	paused: 'Paused',
	done: 'Finished',
	failed: 'Failed',
	cancelled: 'Cancelled',
	unseen: 'End not seen'
};

/** The second line for a job whose end was not seen. */
export const UNSEEN_HINT = 'The printer was not being watched when this print ended.';

/** A print that was running when monitoring stopped: nothing is watching it, so no live figure is shown. */
export const monitoringStoppedLabel = (progress: number | null): string =>
	`Monitoring stopped${progress != null ? ` at ${Math.round(progress)}%` : ''}`;

/** "Start on <printer>" was clicked for this plate: offer to confirm the printer's job is it. */
export interface PrinterExpectedView {
	printerId: string;
	printerName: string;
	buildId: string;
	plateNumber: number;
	partSlugs: string[] | null;
	/** Pieces of the single part in `partSlugs`; null = the whole part. */
	comps?: number[] | null;
	/** The unlinked job the suggestion is about. */
	jobId: string;
	at: number;
}

export const fmtRemaining = (sec: number | undefined | null): string => {
	if (sec == null || !Number.isFinite(sec)) return '';
	const s = Math.max(0, Math.round(sec));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return h ? `${h} h ${m} min` : `${m} min`;
};

/**
 * Printers page job history: jobs linked to a plate (or running/paused right now, so they can be
 * linked) are listed; older unlinked jobs go behind "Other prints on this printer".
 */
export function splitTeamJobs(jobs: PrinterJobView[]): {
	shown: PrinterJobView[];
	other: PrinterJobView[];
} {
	const shown: PrinterJobView[] = [];
	const other: PrinterJobView[] = [];
	for (const j of jobs) {
		if (j.buildId || j.status === 'printing' || j.status === 'paused') shown.push(j);
		else other.push(j);
	}
	return { shown, other };
}

/**
 * Finished prints on `plateNumber` of `buildId` that nobody logged or dismissed yet and that
 * cover some of `partSlugs` (no slugs on either side = the whole plate). Linking another job
 * to the same parts should mention them: the new job's time and filament would be mixed in.
 */
export function unloggedEndedJobs(
	jobs: PrinterJobView[],
	buildId: string,
	plateNumber: number,
	partSlugs?: string[] | null,
	exceptJobId?: string
): PrinterJobView[] {
	return jobs.filter((j) => {
		if (j.id === exceptJobId || !j.pendingConfirm) return false;
		if (j.buildId !== buildId || j.plateNumber !== plateNumber) return false;
		if (!partSlugs?.length || !j.partSlugs?.length) return true;
		return j.partSlugs.some((s) => partSlugs.includes(s));
	});
}

/**
 * Which linked job carries which plate notice. Two running jobs linked to one plate would both
 * find the same unlogged print, so each unlogged print is claimed by the first linked job (in
 * list order) that sees it: the result maps a job id to the unlogged prints it names, and jobs
 * with nothing new to say are left out. Same rules as `unloggedEndedJobs` (the job is not its
 * own earlier print; parts must overlap).
 */
export function unloggedNoticeOwners(
	linked: PrinterJobView[],
	jobs: PrinterJobView[]
): Map<string, PrinterJobView[]> {
	const claimed = new Set<string>();
	const owners = new Map<string, PrinterJobView[]>();
	for (const j of linked) {
		if (!j.buildId || j.plateNumber == null) continue;
		const fresh = unloggedEndedJobs(jobs, j.buildId, j.plateNumber, j.partSlugs, j.id).filter(
			(u) => !claimed.has(u.id)
		);
		if (!fresh.length) continue;
		for (const u of fresh) claimed.add(u.id);
		owners.set(j.id, fresh);
	}
	return owners;
}

/** "Plate 9 has an unlogged failed print from 4:04 PM." (`time` already formatted) */
export function unloggedNotice(job: PrinterJobView, time: string): string {
	// The time stored for an unseen end is when monitoring resumed: not a time of the print.
	if (job.status === 'unseen')
		return `Plate ${job.plateNumber} has an unlogged print whose end was not seen.`;
	const how = job.status === 'done' ? 'earlier' : 'failed';
	return `Plate ${job.plateNumber} has an unlogged ${how} print${time ? ` from ${time}` : ''}.`;
}

/**
 * One sentence for all unlogged prints of a plate: the single-print wording for one, else
 * "Plate 9 has 2 unlogged prints: failed from 4:04 PM, earlier from 5:10 PM." (`timeOf`
 * formats each job's time; it may return '').
 */
export function unloggedNoticeAll(
	unlogged: PrinterJobView[],
	timeOf: (job: PrinterJobView) => string
): string {
	if (unlogged.length === 1) return unloggedNotice(unlogged[0], timeOf(unlogged[0]));
	const parts = unlogged.map((j) => {
		const time = timeOf(j);
		if (j.status === 'unseen') return 'end not seen';
		return `${j.status === 'done' ? 'earlier' : 'failed'}${time ? ` from ${time}` : ''}`;
	});
	return `Plate ${unlogged[0].plateNumber} has ${unlogged.length} unlogged prints: ${parts.join(', ')}.`;
}
