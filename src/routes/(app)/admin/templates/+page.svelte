<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from '#lib/components/Icon.svelte';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const back = $derived(page.data.backBuild as { id: string; name: string } | null);
	const from = $derived(back ? `?from=${back.id}` : '');
</script>

<svelte:head><title>Kits · TMT Build Tracker</title></svelte:head>

<section class="kl-page">
	{#if back}
		<div>
			<a
				class="btn ghost sm back"
				href={resolve('/(app)/builds/[id]', { id: back.id })}
				data-testid="back-to-build-link"
				><span class="btn-arrow" aria-hidden="true">←</span> Back to {back.name}</a
			>
		</div>
	{/if}
	<div class="kl-head">
		<h1>Kits</h1>
		<InfoTip label="About kits">
			Templates installed on this server and which MakeGood files each one has. Part placement for
			the 3D chair is on each kit's page.
		</InfoTip>
	</div>
	<div class="ds-rules">
		{#each data.templates as t (t.id)}
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<a
				class="ds-rules__row kl-row"
				href={resolve('/(app)/admin/templates/[id]', { id: t.id }) + from}
				title={t.model ? `3D model v${t.model.version.slice(0, 8)}` : undefined}
			>
				<span class="kl-name">
					<strong>{t.name}</strong>
					<span class="kl-ver">{t.version}{t.owned ? ' · team copy' : ''}</span>
				</span>
				<span class="kl-facts">
					<span><b>{t.parts}</b> parts</span>
					<span><b>{t.plates}</b> plates</span>
					<span><b>{t.variantGroups}</b> option groups</span>
				</span>
				<span class="ds-state" class:ds-state--ok={t.model} class:ds-state--todo={!t.model}
					>{t.model ? '3D chair ready' : 'No 3D chair yet'}</span
				>
				<span class="kl-go"><Icon name="chevron" /></span>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/each}
	</div>
</section>

<style>
	.kl-page {
		display: grid;
		gap: var(--sp-6);
	}
	.kl-page > div:first-child:not(.kl-head) {
		margin-bottom: calc(-1 * var(--sp-3));
	}
	.kl-head {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
	}
	.kl-head h1 {
		margin: 0;
	}
	.kl-row {
		display: grid;
		grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.6fr) auto 16px;
		gap: var(--sp-1) var(--sp-7);
		padding-block: var(--sp-4);
	}
	.kl-name strong {
		font-weight: 600;
	}
	.kl-ver {
		display: block;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.kl-facts {
		display: flex;
		flex-wrap: wrap;
		font-size: var(--fs-sm);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.kl-facts b {
		color: var(--ink);
		font-weight: 600;
	}
	.kl-facts span {
		white-space: nowrap;
	}
	.kl-facts span + span::before {
		content: '·';
		margin: 0 var(--sp-3);
	}
	.kl-go {
		color: var(--muted);
		display: inline-flex;
	}
	@media (max-width: 760px) {
		.kl-row {
			grid-template-columns: minmax(0, 1fr) auto 16px;
		}
		.kl-facts {
			grid-column: 1 / -1;
			grid-row: 2;
		}
	}
</style>
