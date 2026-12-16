<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getPrinterOptions } from '#lib/client/api.ts';
	import Icon from '#lib/components/Icon.svelte';
	import PrinterForm from '#lib/components/PrinterForm.svelte';
	import type { ConnectionOptionView } from '#lib/printers/connection-options.ts';
	import {
		chooserGroups,
		EXPERIMENTAL_TAG,
		type ChooserEntry
	} from '#lib/printers/integrations-view.ts';
	import { ISSUES_URL } from '#lib/printers/setup-steps.ts';
	import type { PrinterPublic } from '#lib/printers/status.ts';
	import type { PageProps } from './$types';

	/**
	 * Add a printer: the kinds as ruled lists (rendered from the options the server sends), then
	 * the chosen kind's form with its setup steps visible. Afterwards the new printer's page.
	 */
	let { data }: PageProps = $props();

	const listHref = $derived(resolve('/(app)/teams/[slug]/printers', { slug: data.team.slug }));
	let options = $state<ConnectionOptionView[]>([]);
	let loaded = $state(false);
	let error = $state('');
	$effect(() => {
		if (!data.canEdit || data.isDemo) return;
		void getPrinterOptions()
			.then((r) => (options = r.connectionOptions))
			.catch((e) => (error = e instanceof Error ? e.message : 'Could not load the options'))
			.finally(() => (loaded = true));
	});

	let chosen = $state<{ entry: ChooserEntry; key: string } | null>(null);
	const groups = $derived(chooserGroups(options));
	const current = $derived(chosen?.entry.options.find((o) => o.key === chosen?.key));
	const typeChoices = $derived(
		chosen && chosen.entry.options.length > 1
			? chosen.entry.options.map((o) => ({ key: o.key, label: o.linkPrinterType ?? o.label }))
			: []
	);

	function choose(entry: ChooserEntry) {
		const first = entry.options[0];
		chosen = { entry, key: first.key };
	}
	async function done(saved?: PrinterPublic) {
		await goto(
			saved
				? resolve('/(app)/teams/[slug]/printers/[id]', { slug: data.team.slug, id: saved.id })
				: listHref
		);
	}
</script>

<!-- External issue-tracker link only: nothing to resolve. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->
<svelte:head><title>Add a printer · {data.team.name}</title></svelte:head>

<section class="pa-page">
	{#if chosen}
		<button class="btn back sm" type="button" onclick={() => (chosen = null)}
			><span class="btn-arrow" aria-hidden="true">←</span> Other kinds</button
		>
	{:else}
		<a class="btn back sm" href={listHref}
			><span class="btn-arrow" aria-hidden="true">←</span> Printers</a
		>
	{/if}
	<div class="pa-title">
		<h2>Add a printer</h2>
		{#if chosen && current}<span class="ds-facts"><span>{chosen.entry.title}</span></span>{/if}
	</div>

	{#if data.isDemo}
		<p data-testid="add-printer-demo">Printers can't be added in the demo.</p>
	{:else if !data.canEdit}
		<p data-testid="add-printer-viewer">Only team owners and editors can add printers.</p>
	{:else}
		{#if error}<div class="error" role="alert">{error}</div>{/if}
		{#if chosen}
			{#key current?.key}
				<PrinterForm
					flat
					org={data.team.id}
					option={current}
					{typeChoices}
					ontype={(key) => chosen && (chosen = { ...chosen, key })}
					ondone={done}
					oncancel={() => (chosen = null)}
				/>
			{/key}
			<p class="muted pa-note">
				Hours, Prints TPU and preferences are set on the printer's page after it is added.
			</p>
		{:else if loaded}
			<div class="pa-choose" data-testid="printer-chooser">
				<p class="pa-lead">
					What kind of printer? The app only reads a printer's status; it never starts, stops or
					moves it.
				</p>
				{#each groups as g (g.id)}
					<section class="pa-group" aria-labelledby="pa-g-{g.id}">
						<h3 id="pa-g-{g.id}">{g.title}</h3>
						<div class="ds-rules">
							{#each g.entries as e (e.id)}
								<button
									class="ds-rules__row pa-opt"
									type="button"
									data-testid="option-{e.id}"
									onclick={() => choose(e)}
								>
									<b>{e.title}</b>
									{#if e.experimental}<span
											class="ds-badge ds-badge--sm ds-badge--warn"
											data-testid="experimental-tag">{EXPERIMENTAL_TAG}</span
										>{/if}
									<span class="pa-desc">{e.description}</span>
									<span class="pa-chev" aria-hidden="true"><Icon name="chevron" size={16} /></span>
								</button>
							{/each}
						</div>
					</section>
				{/each}
				{#if groups.some((g) => g.entries.some((e) => e.experimental))}
					<p class="muted pa-note" data-testid="experimental-note">
						Options marked {EXPERIMENTAL_TAG} have not been run on real printers yet. If you try one,
						<a href={ISSUES_URL} target="_blank" rel="noreferrer noopener" data-testid="issues-link"
							>tell us how it went</a
						>.
					</p>
				{/if}
			</div>
		{/if}
	{/if}
</section>

<style>
	.pa-page {
		/* The team layout puts no space under its tab bar; this is what Builds has there. */
		padding-top: var(--sp-9);
		display: grid;
		gap: var(--sp-8);
		align-content: start;
		max-width: 46rem;
		min-width: 0;
	}
	.pa-title {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--sp-3) var(--sp-6);
	}
	.pa-title h2 {
		margin: 0;
	}
	.pa-choose {
		display: grid;
		gap: var(--sp-8);
	}
	.pa-lead,
	.pa-note {
		margin: 0;
	}
	.pa-lead {
		font-size: var(--fs-md);
	}
	.pa-group {
		display: grid;
		gap: var(--sp-2);
	}
	.pa-group h3 {
		margin: 0 0 var(--sp-2);
		font: 600 var(--fs-base) / 1.2 var(--f-display);
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--muted);
	}
	.pa-opt {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		grid-template-areas: 'name tag chev' 'desc desc chev';
		column-gap: var(--sp-4);
		padding-block: var(--sp-3);
	}
	.pa-opt b {
		grid-area: name;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.pa-opt :global(.ds-badge) {
		grid-area: tag;
	}
	.pa-desc {
		grid-area: desc;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pa-chev {
		grid-area: chev;
		align-self: center;
		color: var(--muted);
		display: inline-flex;
	}
	.pa-opt:disabled {
		cursor: not-allowed;
		opacity: 0.7;
	}
	.error {
		white-space: normal;
	}
</style>
