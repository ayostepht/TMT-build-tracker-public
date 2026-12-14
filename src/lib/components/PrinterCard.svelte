<script lang="ts">
	import type { Snippet } from 'svelte';
	import InfoTip from './InfoTip.svelte';
	import PrinterStats from './PrinterStats.svelte';
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import { summarizeSchedule } from '#lib/domain/schedule-summary.ts';
	import {
		fmtRemaining,
		PRINTER_KIND_INFO,
		type PrinterPublic,
		type PrinterStatus
	} from '#lib/printers/status.ts';

	/**
	 * Live card for one printer: state, progress, file, time left, temps, CANVAS / AMS slots.
	 * `status` overrides the printer's own (used for the connection-test snapshot).
	 */
	let {
		printer,
		status = undefined,
		compact = false,
		manageHref = undefined,
		actions,
		onSchedule = undefined
	}: {
		printer: Pick<PrinterPublic, 'name' | 'kind' | 'enabled' | 'lastSeenAt' | 'status'> & {
			blocked?: string | null;
			planner?: PrinterPublic['planner'];
		};
		status?: PrinterStatus | null;
		compact?: boolean;
		/** Editors: where this printer is set up (the Integrations page); shown as a small "Manage" button. */
		manageHref?: string;
		actions?: Snippet;
		/** Printers page: shows the schedule line; for editors the button opens the schedule sheet. */
		onSchedule?: () => void;
	} = $props();

	const scheduleText = $derived(summarizeSchedule(printer.planner?.schedule));

	const s = $derived(status === undefined ? printer.status : status);
	/** A printer that is not connected: never contacted, so never "offline". */
	const manual = $derived(printer.kind === 'manual');
	const state = $derived(
		manual
			? 'manual'
			: !printer.enabled || printer.blocked
				? 'disabled'
				: (s?.state ?? 'connecting')
	);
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
</script>

<article
	class="ds-rules pc"
	data-state={state}
	data-testid="printer-card"
	aria-label="{printer.name} status"
>
	<header class="ds-rules__head pc-head">
		<h3>{printer.name}</h3>
		{#if !manual}<span class="pc-kind">{PRINTER_KIND_INFO[printer.kind].label}</span>{/if}
		<span class="ds-state {TONE[state] ?? 'ds-state--todo'}" data-testid="printer-state"
			>{LABEL[state]}</span
		>
	</header>
	<div class="pc-body">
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
		{#if !s && printer.lastSeenAt && !compact}<p class="msg">
				Last seen {new Date(printer.lastSeenAt).toLocaleString()}
			</p>{/if}
	</div>
	{#if printer.planner}
		<div class="ds-rules__row pc-row" data-testid="printer-schedule">
			<span class="pc-sched"
				><span class="msg" data-testid="schedule-summary">{scheduleText || 'No schedule set'}</span
				>{#if !scheduleText}<InfoTip label="About the schedule"
						>No schedule set: the printer counts as always attended.</InfoTip
					>{/if}</span
			>
			<span class="pc-acts">
				{#if onSchedule}<button
						class="btn sm"
						type="button"
						data-testid="schedule-open"
						onclick={onSchedule}>Set hours</button
					>{/if}
				{#if actions}{@render actions()}{/if}
				{#if manageHref}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a class="btn sm" href={manageHref} data-testid="printer-manage">Manage</a>{/if}
			</span>
		</div>
	{:else if actions || manageHref}
		<div class="ds-rules__row pc-row">
			<span class="pc-acts">
				{#if actions}{@render actions()}{/if}
				{#if manageHref}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a class="btn sm" href={manageHref} data-testid="printer-manage">Manage</a>{/if}
			</span>
		</div>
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
	.pc-row {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-right: var(--sp-4);
	}
	.pc-sched {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		min-width: 0;
	}
	.pc-acts {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
		margin-left: auto;
	}
</style>
