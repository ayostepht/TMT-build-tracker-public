<script lang="ts" module>
	import type { PrinterPublic, PrinterStatus } from '#lib/printers/status.ts';

	const LABEL: Record<string, string> = {
		idle: 'Idle',
		printing: 'Printing',
		paused: 'Paused',
		done: 'Finished',
		failed: 'Failed',
		offline: 'Offline',
		error: 'Error',
		disabled: 'Monitoring stopped',
		manual: 'Not connected',
		connecting: 'Connecting…'
	};
	const TONE: Record<string, string> = {
		printing: 'ds-state--run',
		paused: 'ds-state--warn',
		done: 'ds-state--ok',
		idle: 'ds-state--ok',
		failed: 'ds-state--bad',
		error: 'ds-state--bad',
		offline: 'ds-state--bad',
		disabled: 'ds-state--warn'
	};

	/** The state a printer's card shows, with its word and state-word tone (also the printer page's title). */
	export function printerState(
		printer: Pick<PrinterPublic, 'kind' | 'enabled'> & { blocked?: string | null },
		s: PrinterStatus | null | undefined
	): string {
		return printer.kind === 'manual'
			? 'manual'
			: !printer.enabled || printer.blocked
				? 'disabled'
				: (s?.state ?? 'connecting');
	}
	export const stateLabel = (state: string) => LABEL[state];
	export const stateTone = (state: string) => TONE[state] ?? 'ds-state--todo';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ago } from './build-context.svelte.ts';
	import Icon from './Icon.svelte';
	import PrinterStats from './PrinterStats.svelte';
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import { summarizeSchedule } from '#lib/domain/schedule-summary.ts';
	import { fmtRemaining, PRINTER_KIND_INFO } from '#lib/printers/status.ts';

	/**
	 * Live card for one printer: state, progress, file, time left, temps, CANVAS / AMS slots.
	 * `status` overrides the printer's own (used for the connection-test snapshot).
	 * Printers page: `href` makes the name a link and adds the last line (schedule summary and
	 * "Prints and settings ›") that opens the printer's page; `plate` and `notice` are ruled lines
	 * for the plate it is printing and for a print nobody logged. Printer page: `page` drops the
	 * head (the page title says it) and `top` (the camera) sits above the body.
	 */
	let {
		printer,
		status = undefined,
		compact = false,
		href = undefined,
		openLabel = 'Prints and settings',
		page = false,
		top,
		plate,
		notice,
		actions
	}: {
		printer: Pick<PrinterPublic, 'name' | 'kind' | 'enabled' | 'lastSeenAt' | 'status'> & {
			blocked?: string | null;
			planner?: PrinterPublic['planner'];
		};
		status?: PrinterStatus | null;
		compact?: boolean;
		/** Printers page: the printer's own page. */
		href?: string;
		/** The last line's words: editors "Prints and settings", viewers "Prints and hours". */
		openLabel?: string;
		/** Printer page: no head, the camera and the plate line belong to the page. */
		page?: boolean;
		top?: Snippet;
		plate?: Snippet;
		notice?: Snippet;
		actions?: Snippet;
	} = $props();

	const scheduleText = $derived(summarizeSchedule(printer.planner?.schedule));

	/** A printer nobody monitors shows no reading, not even a snapshot passed in. */
	const s = $derived(printer.enabled ? (status === undefined ? printer.status : status) : null);
	/** A printer that is not connected: never contacted, so never "offline". */
	const manual = $derived(printer.kind === 'manual');
	const state = $derived(printerState(printer, s));
</script>

<article
	class="ds-rules pc"
	class:pc--page={page}
	data-state={state}
	data-testid="printer-card"
	aria-label="{printer.name} status"
>
	{#if top}{@render top()}{/if}
	{#if !page}
		<header class="ds-rules__head pc-head">
			<h3>
				{#if href}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a class="pc-name" {href} data-testid="printer-link">{printer.name}</a
					>{:else}{printer.name}{/if}
			</h3>
			{#if !manual}<span class="pc-kind">{PRINTER_KIND_INFO[printer.kind].label}</span>{/if}
			<span class="ds-state {stateTone(state)}" data-testid="printer-state"
				>{stateLabel(state)}</span
			>
		</header>
	{/if}
	<div class="pc-body" class:pc-body--page={page && !!top}>
		{#if manual}
			<p class="msg" data-testid="printer-manual">
				The app does not contact this printer. Prints on it are logged by hand.
			</p>
		{:else if printer.blocked}
			<p class="msg" data-testid="printer-blocked">{printer.blocked}</p>
		{:else if s && (s.state === 'printing' || s.state === 'paused' || s.state === 'done')}
			{#if s.fileName || s.elapsedSec !== undefined}<div class="pc-line">
					{#if s.fileName}<span class="file" title={s.fileName} data-testid="printer-file"
							>{s.fileName}</span
						>{/if}
					{#if s.elapsedSec !== undefined}<span class="pc-el"
							>{fmtRemaining(s.elapsedSec)} elapsed</span
						>{/if}
				</div>{/if}
			<div class="prog" data-testid="printer-progress">
				<div
					class="pc-bar"
					role="progressbar"
					aria-valuenow={s.progress ?? 0}
					aria-valuemin="0"
					aria-valuemax="100"
					aria-label="Print progress"
				>
					<span style="width:{s.progress ?? 0}%;background:var(--accent)"></span>
				</div>
				<b class="num">{s.progress != null ? Math.round(s.progress) : '–'}%</b>
			</div>
			<PrinterStats
				layer={s.layer}
				totalLayers={s.totalLayers}
				remainingSec={s.state !== 'done' ? s.remainingSec : undefined}
				nozzleC={compact ? undefined : s.nozzleC}
				bedC={compact ? undefined : s.bedC}
				chamberC={compact ? undefined : s.chamberC}
				idLayer={s.layer !== undefined && s.totalLayers ? undefined : 'printer-layers'}
				idLeft="printer-left"
				idNozzle="printer-nozzle"
			/>
		{:else if s && (s.state === 'offline' || s.state === 'error') && s.message}
			<p class="msg">{s.message}</p>
		{:else if !s && printer.enabled}
			<p class="msg">Waiting for the first status…</p>
		{:else if page && !printer.enabled && !manual}
			<p class="msg" data-testid="printer-stopped">
				Monitoring is stopped. Resume it under Settings to see this printer's status and camera.
			</p>
		{/if}

		{#if !compact && !printer.blocked && s && s.state !== 'offline'}
			{#if !(s.state === 'printing' || s.state === 'paused' || s.state === 'done')}
				<PrinterStats
					nozzleC={s.nozzleC}
					bedC={s.bedC}
					chamberC={s.chamberC}
					idNozzle="printer-nozzle"
				/>
			{/if}
			{#if s.filaments?.length}
				<div class="slots" aria-label="Filament slots">
					{#each s.filaments as f (f.slot)}
						<span class="slot"
							><i style="background:{colorOrToken(f.color)}"></i>{f.slot}{f.type
								? ` ${f.type}`
								: ''}</span
						>
					{/each}
				</div>
			{/if}
		{/if}
		{#if !s && printer.enabled && printer.lastSeenAt && !compact}<p class="msg">
				Last seen {ago(printer.lastSeenAt)}
			</p>{/if}
	</div>
	{#if plate}{@render plate()}{/if}
	{#if notice}{@render notice()}{/if}
	{#if actions}
		<div class="ds-rules__row pc-row"><span class="pc-acts">{@render actions()}</span></div>
	{/if}
	{#if href}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="ds-rules__row pc-open" {href} data-testid="printer-schedule">
			<span class="msg" data-testid="schedule-summary"
				>{scheduleText ||
					'No schedule set: counts as always attended, so plates may be planned overnight.'}</span
			>
			<span class="pc-go">{openLabel}<Icon name="chevron" size={14} /></span>
		</a>
	{/if}
</article>

<style>
	.pc-head {
		padding-right: var(--sp-7);
		column-gap: var(--sp-4);
	}
	h3 {
		margin: 0;
		font-size: var(--fs-lg);
		overflow-wrap: anywhere;
	}
	.pc-kind {
		font-size: var(--fs-xs);
		color: var(--muted);
	}
	.pc-head .ds-state {
		margin-left: auto;
	}
	.pc-body {
		display: grid;
		gap: var(--sp-3);
		padding: 0 var(--sp-7) var(--sp-5);
		min-width: 0;
	}
	.pc-body:empty {
		display: none;
	}
	/* Printer page: a card with nothing in it (idle, no readings) is not drawn as an empty box. */
	.pc--page:not(:has(> :global(:not(.pc-body:empty)))) {
		display: none;
	}
	.prog {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
	}
	.pc-bar {
		flex: 1;
		height: 8px;
		border-radius: var(--r-md);
		background: var(--line);
		overflow: hidden;
		display: flex;
	}
	.pc-bar span {
		display: block;
		height: 100%;
		transition: width 0.3s;
	}
	@media (prefers-reduced-motion: reduce) {
		.pc-bar span {
			transition: none;
		}
	}
	.pc-line {
		display: flex;
		align-items: baseline;
		gap: var(--sp-5);
		min-width: 0;
		font-size: var(--fs-xs);
		color: var(--muted);
	}
	.pc-el {
		flex: none;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.file {
		flex: 0 1 auto;
		min-width: 0;
		font-family: var(--f-mono);
		font-size: var(--fs-xs);
		color: var(--muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.slots {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2) var(--sp-5);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.slot {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.slot i {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		border: 1px solid var(--line);
		display: inline-block;
	}
	.msg {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pc-body--page {
		padding-top: var(--sp-6);
	}
	.pc-name {
		color: var(--ink);
		text-decoration: none;
	}
	.pc-name:hover {
		text-decoration: underline;
	}
	.pc-row {
		justify-content: flex-end;
		flex-wrap: wrap;
		padding-right: var(--sp-4);
	}
	.pc-acts {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
	}
	/* The last line of a printer: where it opens. */
	a.pc-open {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-right: var(--sp-5);
	}
	.pc-go {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-2);
		color: var(--accent);
		font-size: var(--fs-sm);
		font-weight: 600;
		white-space: nowrap;
		margin-left: auto;
	}
</style>
