<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { jobAction } from '#lib/client/api.ts';
	import { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import PrinterCard from '#lib/components/PrinterCard.svelte';
	import PrinterScheduleSheet from '#lib/components/PrinterScheduleSheet.svelte';
	import UnloggedNotice from '#lib/components/UnloggedNotice.svelte';
	import { ago } from '#lib/components/build-context.svelte.ts';
	import PrinterJobLink from '#lib/components/PrinterJobLink.svelte';
	import {
		splitTeamJobs,
		JOB_STATUS_LABEL,
		unloggedNoticeOwners,
		type PrinterJobView
	} from '#lib/printers/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const store = new PrinterStore(untrack(() => data.team.id));
	$effect(() => store.acquire());

	const integrationsHref = $derived(
		resolve('/(app)/teams/[slug]/integrations', { slug: data.team.slug })
	);
	async function unlink(id: string) {
		await jobAction(id, { action: 'unlink' }).catch(() => {});
		await store.load();
	}
	let schedFor = $state<string | null>(null);
	let schedOpen = $state(false);
	const schedPrinter = $derived(store.printers.find((p) => p.id === schedFor) ?? null);
	const split = $derived(splitTeamJobs(store.jobs));
	/** One notice per plate, on the first running job linked to it. */
	const unloggedOwners = $derived(
		unloggedNoticeOwners(
			split.shown.filter((j) => j.status === 'printing' || j.status === 'paused'),
			store.jobs
		)
	);
	const when = (iso: string | null) => (iso ? ago(iso) : '');
	const whenFull = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : undefined);
</script>

<svelte:head><title>Printers · {data.team.name}</title></svelte:head>

<section class="pr-page">
	<div class="pr-head">
		<h2>Printers</h2>
		<InfoTip label="About printers">
			Live progress of the printers your team prints on, and the prints they ran. Status is
			read-only: this app never starts, stops or moves a printer. Printers are set up on the
			Integrations page.
		</InfoTip>
		{#if data.canEdit && store.printers.length}
			<a class="btn pr-manage" href={integrationsHref} data-testid="printers-manage"
				>Add or manage printers</a
			>
		{/if}
	</div>
	{#if store.error}<div class="error" role="alert">{store.error}</div>{/if}

	{#if store.loaded && !store.printers.length}
		<div class="card pr-empty" data-testid="printers-empty">
			<p>
				<b>No printers yet.</b> Add one on the Integrations page to see its status here, or add a printer
				that is not connected to note which printer a print used.
			</p>
			{#if data.canEdit}
				<a class="btn primary" href={integrationsHref} data-testid="printers-manage"
					>Add or manage printers</a
				>
			{:else}
				<p class="muted">Ask a team owner or editor to add printers.</p>
			{/if}
		</div>
	{/if}

	<div class="grid" data-testid="printer-list">
		{#each store.printers as p (p.id)}
			<PrinterCard
				printer={p}
				manageHref={data.canEdit ? integrationsHref : undefined}
				onSchedule={data.canEdit
					? () => {
							schedFor = p.id;
							schedOpen = true;
						}
					: undefined}
			/>
		{/each}
	</div>

	{#if schedPrinter}
		<PrinterScheduleSheet
			bind:open={schedOpen}
			printerId={schedPrinter.id}
			printerName={schedPrinter.name}
			schedule={schedPrinter.planner.schedule}
			defaults={schedPrinter.planner.defaults}
			onsaved={() => store.load()}
		/>
	{/if}

	{#snippet jobRow(j: PrinterJobView, older: boolean)}
		{@const canLink = data.canEdit && (older || j.status === 'printing' || j.status === 'paused')}
		<li class="ds-rules__row pr-job">
			<div class="pr-job-main">
				<span class="pr-file">{j.fileName || 'Unnamed print'}</span>
				<span class="ds-facts"
					><span>{j.printerName}</span><span>{JOB_STATUS_LABEL[j.status]}</span
					>{#if j.progress != null}<span>{Math.round(j.progress)}%</span>{/if}<span
						title={whenFull(j.startedAt)}>{when(j.startedAt)}</span
					></span
				>
				{#if data.canEdit && unloggedOwners.get(j.id)}
					<UnloggedNotice unlogged={unloggedOwners.get(j.id)} testid="linked-unlogged" linked />
				{/if}
				{#if !(j.buildId && j.plateNumber != null) && canLink}
					<PrinterJobLink
						job={j}
						builds={store.builds}
						exp={store.expected.find((e) => e.jobId === j.id)}
						jobs={store.jobs}
						onlinked={() => store.load()}
					/>
				{/if}
			</div>
			<div class="pr-job-acts">
				{#if j.buildId && j.plateNumber != null}
					<a class="btn sm" href={resolve('/(app)/builds/[id]', { id: j.buildId })}
						>Plate {j.plateNumber}</a
					>
					{#if j.runId && j.runId !== 'dismissed'}<span class="pr-note">logged</span
						>{:else if j.pendingConfirm}<span class="pr-note">waiting for your print log</span>{/if}
					{#if data.canEdit && (j.status === 'printing' || j.status === 'paused')}
						<button class="btn ghost sm" type="button" onclick={() => unlink(j.id)}>Unlink</button>
					{/if}
				{:else}
					<span class="pr-note">Not linked to a plate</span>
				{/if}
			</div>
		</li>
	{/snippet}

	{#if split.shown.length || split.other.length}
		<h2>Recent prints</h2>
		{#if split.shown.length}
			<ul class="ds-rules pr-list" data-testid="job-list">
				{#each split.shown as j (j.id)}
					{@render jobRow(j, false)}
				{/each}
			</ul>
		{:else}
			<p class="muted">No prints linked to a plate yet.</p>
		{/if}
		{#if split.other.length}
			<details class="pr-other" data-testid="other-jobs">
				<summary class="pr-other-sum">Other prints on this printer ({split.other.length})</summary>
				<ul class="ds-rules pr-list" data-testid="other-job-list">
					{#each split.other as j (j.id)}
						{@render jobRow(j, true)}
					{/each}
				</ul>
			</details>
		{/if}
	{/if}
</section>

<style>
	/* The page's vertical rhythm: sections and the printer list never touch. */
	.pr-page {
		display: grid;
		gap: var(--sp-6);
		align-content: start;
	}
	.pr-page > h2:not(:first-child) {
		margin-top: var(--sp-4);
	}
	.pr-page > p {
		margin: 0;
	}
	.pr-other summary {
		cursor: pointer;
		color: var(--muted);
		font-size: var(--fs-sm);
		padding: var(--sp-3) 0;
	}
	/* A 44px-tall row on touch screens and phone widths, like the .btn rule in app.css. */
	@media (pointer: coarse), (max-width: 760px) {
		.pr-other-sum {
			box-sizing: border-box;
			min-height: 44px;
			padding-block: 12px;
		}
	}
	.pr-other ul {
		margin-top: var(--sp-3);
	}
	.pr-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
	}
	.pr-head h2 {
		margin: 0;
	}
	.pr-manage {
		margin-left: auto;
	}
	.pr-empty {
		display: grid;
		gap: var(--sp-4);
		justify-items: start;
	}
	.pr-empty p {
		margin: 0;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
		gap: var(--sp-5);
	}
	.pr-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.pr-job {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: var(--sp-3);
	}
	.pr-job-main {
		display: grid;
		gap: 2px;
		min-width: 0;
		flex: 1 1 14rem;
	}
	.pr-file {
		font-family: var(--f-mono);
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	.pr-job-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
		margin-left: auto;
	}
	.pr-note {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.error {
		white-space: normal;
	}
</style>
