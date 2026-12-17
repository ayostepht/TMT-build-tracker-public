<script lang="ts">
	import { resolve } from '$app/paths';
	import { jobAction } from '#lib/client/api.ts';
	import type { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import {
		JOB_STATUS_LABEL,
		UNSEEN_HINT,
		monitoringStoppedLabel,
		type PrinterJobView
	} from '#lib/printers/status.ts';
	import { ago } from './build-context.svelte.ts';
	import PrinterJobLink from './PrinterJobLink.svelte';
	import UnloggedNotice from './UnloggedNotice.svelte';

	/**
	 * One print as a ruled line (Printers page "Recent prints", a printer's "Prints on this
	 * printer"): file, facts, the plate it is linked to, "Link to plate…" for an unlinked one an
	 * editor can still link, Unlink on a running linked one. `unlogged` is the notice this job
	 * carries (the printer's page; the Printers page puts it on the printer's card instead).
	 */
	let {
		job: j,
		store,
		canEdit,
		older = false,
		showPrinter = true,
		unlogged = undefined
	}: {
		job: PrinterJobView;
		store: PrinterStore;
		canEdit: boolean;
		/** A print listed under "not linked to a plate": it can be linked after the fact. */
		older?: boolean;
		showPrinter?: boolean;
		unlogged?: PrinterJobView[];
	} = $props();

	const running = $derived(j.status === 'printing' || j.status === 'paused');
	/** The print was running when monitoring stopped: nothing is watching it now. */
	const unwatched = $derived(running && store.monitoringStopped(j.printerId));
	const canLink = $derived(canEdit && !unwatched && (older || running));
	const linked = $derived(!!(j.buildId && j.plateNumber != null));
	const when = (iso: string | null) => (iso ? ago(iso) : '');
	const whenFull = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : undefined);
	async function unlink() {
		await jobAction(j.id, { action: 'unlink' }).catch(() => {});
		await store.load();
	}
</script>

<li class="ds-rules__row pjr">
	<div class="pjr-main">
		<span class="pjr-file">{j.fileName || 'Unnamed print'}</span>
		<span class="ds-facts"
			>{#if showPrinter}<span>{j.printerName}</span>{/if}{#if unwatched}<span
					data-testid="job-unwatched">{monitoringStoppedLabel(j.progress)}</span
				>{:else}<span>{JOB_STATUS_LABEL[j.status]}</span>{#if j.progress != null}<span
						>{Math.round(j.progress)}%</span
					>{/if}{/if}<span title={whenFull(j.startedAt)}>{when(j.startedAt)}</span></span
		>
		{#if j.status === 'unseen'}<span class="pjr-note" data-testid="job-unseen">{UNSEEN_HINT}</span
			>{/if}
		{#if canEdit && unlogged}
			<UnloggedNotice {unlogged} testid="linked-unlogged" linked />
		{/if}
		{#if !linked && canLink}
			<PrinterJobLink
				job={j}
				builds={store.builds}
				exp={store.expected.find((e) => e.jobId === j.id)}
				jobs={store.jobs}
				onlinked={() => store.load()}
			/>
		{/if}
	</div>
	<div class="pjr-acts">
		{#if linked}
			<a class="btn sm" href={resolve('/(app)/builds/[id]', { id: j.buildId ?? '' })}
				>Plate {j.plateNumber}</a
			>
			{#if j.runId && j.runId !== 'dismissed'}<span class="pjr-note">logged</span
				>{:else if j.pendingConfirm}<span class="pjr-note">waiting for your print log</span>{/if}
			{#if canEdit && running}
				<button class="btn ghost sm" type="button" onclick={unlink}>Unlink</button>
			{/if}
		{:else if !canLink}
			<span class="pjr-note">Not linked to a plate</span>
		{/if}
	</div>
</li>

<style>
	.pjr {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: var(--sp-3);
	}
	.pjr-main {
		display: grid;
		gap: 2px;
		min-width: 0;
		flex: 1 1 14rem;
	}
	.pjr-file {
		font-family: var(--f-mono);
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	.pjr-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
		margin-left: auto;
	}
	.pjr-note {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
</style>
