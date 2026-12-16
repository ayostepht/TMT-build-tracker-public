<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { jobAction } from '#lib/client/api.ts';
	import { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import CameraTile from '#lib/components/CameraTile.svelte';
	import PrinterCard, {
		printerState,
		stateLabel,
		stateTone
	} from '#lib/components/PrinterCard.svelte';
	import PrinterJobRow from '#lib/components/PrinterJobRow.svelte';
	import PrinterSettings from '#lib/components/PrinterSettings.svelte';
	import UnloggedNotice from '#lib/components/UnloggedNotice.svelte';
	import { connectionLabel } from '#lib/printers/integrations-view.ts';
	import {
		PRINTER_KIND_INFO,
		unloggedNoticeOwners,
		type PrinterJobView
	} from '#lib/printers/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const store = new PrinterStore(untrack(() => data.team.id));
	$effect(() => store.acquire());

	const printer = $derived(store.printers.find((p) => p.id === data.printerId) ?? null);
	const gone = $derived(store.loaded && !store.error && !printer);
	const state = $derived(printer ? printerState(printer, printer.status) : null);
	const manual = $derived(printer?.connection === 'manual');

	const running = (j: PrinterJobView) => j.status === 'printing' || j.status === 'paused';
	/** This printer's prints, newest first as the API sends them. */
	const jobs = $derived(store.jobs.filter((j) => j.printerId === data.printerId));
	const plateJob = $derived(
		jobs.find((j) => running(j) && j.buildId && j.plateNumber != null) ?? null
	);
	const buildName = $derived(store.builds.find((b) => b.id === plateJob?.buildId)?.name);
	/** One notice per plate, on the first running job linked to it. */
	const unloggedOwners = $derived(unloggedNoticeOwners(jobs.filter(running), store.jobs));

	/** What nobody logged yet on this printer (editors): its own finished prints waiting for a log, plus what a running linked job names. */
	const owed = $derived.by(() => {
		if (!data.canEdit) return [];
		const list = jobs.filter((j) => j.pendingConfirm && j.buildId && j.plateNumber != null);
		for (const js of unloggedOwners.values())
			for (const j of js) if (!list.some((x) => x.id === j.id)) list.push(j);
		return list;
	});

	async function unlink(id: string) {
		await jobAction(id, { action: 'unlink' }).catch(() => {});
		await store.load();
	}
	const listHref = $derived(resolve('/(app)/teams/[slug]/printers', { slug: data.team.slug }));
</script>

<svelte:head
	><title>{printer?.name ?? data.printerName} · Printers · {data.team.name}</title></svelte:head
>

<section class="pq-page">
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
	<a class="btn back sm" href={listHref} data-testid="printer-back"
		><span class="btn-arrow" aria-hidden="true">←</span> Printers</a
	>
	<div class="pq-title">
		<h2>{printer?.name ?? data.printerName}</h2>
		{#if printer}
			<span class="ds-facts"
				>{#if manual}<span>Not connected</span>{:else}<span
						>{PRINTER_KIND_INFO[printer.kind].label}</span
					><span>{connectionLabel(printer).split(' · ')[1]}</span>{/if}</span
			>
			{#if state}<span class="ds-state {stateTone(state)}" data-testid="printer-state"
					>{stateLabel(state)}</span
				>{/if}
		{/if}
	</div>
	{#if store.error}<div class="error" role="alert">{store.error}</div>{/if}
	{#if gone}
		<p class="muted" data-testid="printer-gone">
			This printer is not in the team any more. <!-- eslint-disable-next-line svelte/no-navigation-without-resolve --><a
				href={listHref}>Back to Printers</a
			>.
		</p>
	{/if}

	{#if printer}
		<div class="pq-detail">
			<div class="pq-col">
				<PrinterCard {printer} page>
					{#snippet top()}
						{#if !manual && printer.enabled}
							<div class="pq-cam"><CameraTile printerId={printer.id} name={printer.name} /></div>
						{/if}
					{/snippet}
					{#snippet notice()}
						{#if owed.length}
							<UnloggedNotice unlogged={owed} testid="printer-unlogged" linked line />
						{/if}
					{/snippet}
					{#snippet plate()}
						{#if plateJob}
							<div class="ds-rules__row pq-row" data-testid="printer-plate">
								<div class="pq-row-main">
									<span
										>Plate {plateJob.plateNumber}{#if buildName}&nbsp;of
											<b>{buildName}</b>{/if}</span
									>
								</div>
								<span class="pq-acts">
									<a
										class="pill-link"
										href={resolve('/(app)/builds/[id]', { id: plateJob.buildId ?? '' })}
										>Open plate {plateJob.plateNumber}</a
									>
									{#if data.canEdit}
										<button class="btn ghost sm" type="button" onclick={() => unlink(plateJob.id)}
											>Unlink</button
										>
									{/if}
								</span>
							</div>
						{/if}
					{/snippet}
				</PrinterCard>

				<section class="pq-sec" aria-labelledby="pq-prints">
					<h2 id="pq-prints">Prints on this printer</h2>
					{#if jobs.length}
						<ul class="ds-rules pq-list" data-testid="job-list">
							{#each jobs as j (j.id)}
								<PrinterJobRow
									job={j}
									{store}
									canEdit={data.canEdit}
									older={!j.buildId}
									showPrinter={false}
									unlogged={unloggedOwners.get(j.id)}
								/>
							{/each}
						</ul>
					{:else if store.loaded}
						<p class="muted">No prints on this printer yet.</p>
					{/if}
				</section>
			</div>
			<div class="pq-col">
				<PrinterSettings
					orgId={data.team.id}
					slug={data.team.slug}
					{store}
					{printer}
					canEdit={data.canEdit}
				/>
			</div>
		</div>
	{/if}
</section>

<style>
	.pq-page {
		/* The team layout puts no space under its tab bar; this is what Builds has there. */
		padding-top: var(--sp-9);
		display: grid;
		gap: var(--sp-8);
		align-content: start;
		min-width: 0;
	}
	.pq-title {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--sp-3) var(--sp-6);
	}
	.pq-title h2 {
		font-size: var(--fs-2xl);
		margin: 0;
		overflow-wrap: anywhere;
	}
	.pq-title .ds-state {
		align-self: center;
	}
	.pq-detail {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--sp-10);
		align-items: start;
	}
	@media (min-width: 900px) {
		.pq-detail {
			grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
		}
	}
	.pq-col {
		display: grid;
		gap: var(--sp-10);
		align-content: start;
		min-width: 0;
	}
	.pq-cam {
		padding: var(--sp-6) var(--sp-7) 0;
	}
	.pq-row {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: var(--sp-3);
		padding-right: var(--sp-4);
	}
	.pq-row-main {
		display: grid;
		gap: 2px;
		min-width: 0;
		flex: 1 1 9rem;
		font-size: var(--fs-sm);
	}
	.pq-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
		margin-left: auto;
	}
	.pq-sec {
		display: grid;
		gap: var(--sp-5);
		align-content: start;
		min-width: 0;
	}
	.pq-sec h2 {
		margin: 0;
		font-size: var(--fs-xl);
	}
	.pq-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.error {
		white-space: normal;
	}
</style>
