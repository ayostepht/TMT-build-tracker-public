<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { jobAction } from '#lib/client/api.ts';
	import { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import PrinterCard from '#lib/components/PrinterCard.svelte';
	import PrinterJobRow from '#lib/components/PrinterJobRow.svelte';
	import PrintersForAll from '#lib/components/PrintersForAll.svelte';
	import UnloggedNotice from '#lib/components/UnloggedNotice.svelte';
	import {
		splitTeamJobs,
		unloggedNoticeOwners,
		type PrinterJobView
	} from '#lib/printers/status.ts';
	import { addPrinterHref, printerHref } from '#lib/workspace-links.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const store = new PrinterStore(untrack(() => data.team.id));
	$effect(() => store.acquire());

	const addHref = $derived(addPrinterHref(data.team.slug));
	const split = $derived(splitTeamJobs(store.jobs));
	const running = (j: PrinterJobView) => j.status === 'printing' || j.status === 'paused';
	const buildName = (id: string | null) => store.builds.find((b) => b.id === id)?.name;

	/** The running job linked to a plate on each printer (the plate line of its card). */
	const plateJob = (printerId: string) =>
		store.jobs.find(
			(j) => j.printerId === printerId && running(j) && j.buildId && j.plateNumber != null
		);

	/**
	 * What nobody logged yet, per printer (editors): finished prints of this printer linked to a
	 * plate and waiting for their print log, plus the unlogged prints a running linked job names.
	 */
	const unloggedBy = $derived.by(() => {
		const by: Record<string, PrinterJobView[]> = {};
		if (!data.canEdit) return by;
		const add = (printerId: string, js: PrinterJobView[]) => {
			const list = by[printerId] ?? [];
			for (const j of js) if (!list.some((x) => x.id === j.id)) list.push(j);
			by[printerId] = list;
		};
		for (const j of store.jobs) {
			if (j.pendingConfirm && j.buildId && j.plateNumber != null) add(j.printerId, [j]);
		}
		const owners = unloggedNoticeOwners(store.jobs.filter(running), store.jobs);
		for (const [jobId, js] of owners) {
			const p = store.jobs.find((j) => j.id === jobId)?.printerId;
			if (p) add(p, js);
		}
		return by;
	});

	async function unlink(id: string) {
		await jobAction(id, { action: 'unlink' }).catch(() => {});
		await store.load();
	}
</script>

<svelte:head><title>Printers · {data.team.name}</title></svelte:head>

<section class="pp-page">
	<div class="pp-head">
		<h2>Printers</h2>
		<InfoTip label="About printers">
			Live progress of the printers your team prints on, and the prints they ran. Status is
			read-only: this app never starts, stops or moves a printer.
		</InfoTip>
		{#if data.canEdit && !data.isDemo && store.printers.length}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a class="btn pp-act" href={addHref} data-testid="add-printer">Add a printer</a>
		{/if}
	</div>
	{#if data.isDemo}
		<p class="muted pp-demo" data-testid="printers-demo-note">
			Printers can't be added in the demo.
		</p>
	{/if}
	{#if store.error}<div class="error" role="alert">{store.error}</div>{/if}

	{#if store.loaded && !store.printers.length}
		<section class="card pp-empty" data-testid="printers-empty">
			<h3>No printers yet</h3>
			{#if data.isDemo}
				<p class="muted">Printers can't be added in the demo.</p>
			{:else if data.canEdit}
				<p>Add the printers your team prints on. Two ways:</p>
				<ul class="pp-ways">
					<li>
						<b>Connected:</b> see live progress and the camera here and next to your builds. The app only
						reads status.
					</li>
					<li><b>Not connected:</b> a name only, to note which printer a print used.</li>
				</ul>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a class="btn primary" href={addHref} data-testid="add-printer">Add a printer</a>
			{:else}
				<p class="muted">
					When a team owner or editor adds the team's printers, their live progress shows here. Ask
					an owner or editor to add them.
				</p>
			{/if}
		</section>
	{/if}

	{#if store.printers.length}
		<div class="pp-grid" data-testid="printer-list">
			{#each store.printers as p (p.id)}
				{@const pj = plateJob(p.id)}
				{@const owed = unloggedBy[p.id]}
				<PrinterCard
					printer={p}
					href={printerHref(data.team.slug, p.id)}
					openLabel={data.canEdit ? 'Prints and settings' : 'Prints and hours'}
				>
					{#snippet plate()}
						{#if pj}
							<div class="ds-rules__row pp-row" data-testid="printer-plate">
								<div class="pp-row-main">
									<span
										>Plate {pj.plateNumber}{#if buildName(pj.buildId)}&nbsp;of
											<b>{buildName(pj.buildId)}</b>{/if}</span
									>
								</div>
								<span class="pp-acts">
									<a
										class="pill-link"
										href={resolve('/(app)/builds/[id]', { id: pj.buildId ?? '' })}
										>Open plate {pj.plateNumber}</a
									>
									{#if data.canEdit}
										<button class="btn ghost sm" type="button" onclick={() => unlink(pj.id)}
											>Unlink</button
										>
									{/if}
								</span>
							</div>
						{/if}
					{/snippet}
					{#snippet notice()}
						{#if owed?.length}
							<UnloggedNotice unlogged={owed} testid="printer-unlogged" linked line />
						{/if}
					{/snippet}
				</PrinterCard>
			{/each}
		</div>
	{/if}

	<div class="pp-two">
		{#if split.shown.length || split.other.length}
			<section class="pp-sec" aria-labelledby="recent-h">
				<h2 id="recent-h">Recent prints</h2>
				{#if split.shown.length}
					<ul class="ds-rules pp-list" data-testid="job-list">
						{#each split.shown as j (j.id)}
							<PrinterJobRow job={j} {store} canEdit={data.canEdit} />
						{/each}
					</ul>
				{:else}
					<p class="muted">No prints linked to a plate yet.</p>
				{/if}
				{#if split.other.length}
					<details class="pp-other" data-testid="other-jobs">
						<summary class="pp-other-sum"
							>Prints not linked to a plate ({split.other.length})</summary
						>
						<ul class="ds-rules pp-list" data-testid="other-job-list">
							{#each split.other as j (j.id)}
								<PrinterJobRow job={j} {store} canEdit={data.canEdit} older />
							{/each}
						</ul>
					</details>
				{/if}
			</section>
		{/if}
		<PrintersForAll orgId={data.team.id} {store} isEditor={data.canEdit} />
	</div>
</section>

<style>
	.pp-demo {
		margin: 0;
	}
	.pp-page {
		/* The team layout puts no space under its tab bar; this is what Builds has there. */
		padding-top: var(--sp-9);
		display: grid;
		gap: var(--sp-10);
		align-content: start;
		min-width: 0;
	}
	.pp-head {
		display: flex;
		flex-wrap: wrap;
		/* Top-aligned, so the heading starts where Members' does (a taller button must not push it down). */
		align-items: flex-start;
		gap: var(--sp-3) var(--sp-4);
	}
	.pp-head h2 {
		margin: 0;
	}
	.pp-act {
		margin-left: auto;
	}
	.pp-empty {
		max-width: 46rem;
		justify-items: start;
	}
	.pp-empty h3 {
		margin: 0;
		font-size: var(--fs-xl);
	}
	.pp-empty p {
		margin: 0;
	}
	.pp-ways {
		display: grid;
		gap: var(--sp-2);
		margin: 0;
		padding: 0 0 0 1.1em;
		font-size: var(--fs-md);
	}
	.pp-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(400px, 100%), 1fr));
		gap: var(--sp-6);
		align-items: start;
	}
	.pp-row {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: var(--sp-3);
		padding-right: var(--sp-4);
	}
	.pp-row-main {
		display: grid;
		gap: 2px;
		min-width: 0;
		flex: 1 1 9rem;
		font-size: var(--fs-sm);
	}
	.pp-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
		margin-left: auto;
	}
	.pp-two {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--sp-10);
		align-items: start;
	}
	@media (min-width: 900px) {
		.pp-two {
			grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
		}
	}
	.pp-sec {
		display: grid;
		gap: var(--sp-5);
		align-content: start;
		min-width: 0;
	}
	.pp-sec h2 {
		margin: 0;
		font-size: var(--fs-xl);
	}
	.pp-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.pp-other summary {
		cursor: pointer;
		color: var(--muted);
		font-size: var(--fs-sm);
		padding: var(--sp-3) 0;
	}
	/* A 44px-tall row on touch screens and phone widths, like the .btn rule in app.css. */
	@media (pointer: coarse), (max-width: 760px) {
		.pp-other-sum {
			box-sizing: border-box;
			min-height: 44px;
			padding-block: 12px;
		}
	}
	.pp-other ul {
		margin-top: var(--sp-3);
	}
	.error {
		white-space: normal;
	}
</style>
