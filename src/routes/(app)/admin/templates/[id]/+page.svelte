<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from '#lib/components/Icon.svelte';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import PlacementEditor from '#lib/components/PlacementEditor.svelte';
	import KitStatus from '#lib/components/kit/KitStatus.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let advOpen = $state(false);
	const back = $derived(page.data.backBuild as { id: string; name: string } | null);

	// Counts for the placement head, from the data this page already has (plates and option groups
	// are not in it, so they are not shown here; the Kits list has them).
	const counts = $derived.by(() => {
		const m = data.model;
		if (!m) return null;
		const inGlb = new Set(m.slugs);
		const placedSlugs = new Set(m.placements.filter((p) => p.placed).map((p) => p.slug));
		let placed = 0;
		let without = 0;
		for (const p of data.parts) {
			if (!inGlb.has(p.slug)) without++;
			else if (placedSlugs.has(p.slug)) placed++;
		}
		return { placed, notPlaced: data.parts.length - placed - without, without };
	});

	// A click inside the tip bubble would toggle the <details>; only the summary row itself may.
	function keepOpenState(e: MouseEvent) {
		if ((e.target as HTMLElement).closest('.info-tip')) e.preventDefault();
	}
</script>

<svelte:head><title>{data.template.name} · Kit admin · TMT Build Tracker</title></svelte:head>

<section class="kp-page">
	<div class="kp-crumb">
		<a class="btn ghost sm back" href={resolve('/(app)/admin/templates')}
			><span class="btn-arrow" aria-hidden="true">←</span> Kits</a
		>
		{#if back}
			<a
				class="btn ghost sm back"
				href={resolve('/(app)/builds/[id]', { id: back.id })}
				data-testid="back-to-build-link"
				><span class="btn-arrow" aria-hidden="true">←</span> Back to {back.name}</a
			>
		{/if}
	</div>
	<div class="kp-ph">
		<h1>{data.template.name}</h1>
		<span class="kp-facts">
			<span>{data.template.version}</span>
			<span><b>{data.parts.length}</b> parts</span>
		</span>
	</div>

	<KitStatus templateId={data.template.id}>
		{#snippet head()}
			<InfoTip label="About adding or replacing files">
				<p>To add or replace files, open a build and use Files, then Print settings.</p>
				<p>The setup steps of a new build do the same in "Choose build template".</p>
			</InfoTip>
			{#if back}
				<span class="kp-sp"></span>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					class="btn sm go"
					href={resolve('/(app)/builds/[id]/files', { id: back.id }) + '#settings'}
					>Open Print settings <span class="btn-arrow" aria-hidden="true">→</span></a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		{/snippet}
	</KitStatus>

	<details
		class="ds-rules kp-adv"
		data-testid="advanced-placement"
		ontoggle={(e) => (advOpen = e.currentTarget.open)}
	>
		<summary onclick={keepOpenState}>
			<span class="kp-chev" aria-hidden="true"><Icon name="chevron" /></span>
			<h2>Part placement</h2>
			<InfoTip label="About part placement">
				<p>Advanced. Pick a part (tap it in the 3D view or in the list) and nudge it into place.</p>
				<p>
					Positions are millimetres, y up; the model keeps each part in its own STEP frame, so
					nothing is reconverted.
				</p>
			</InfoTip>
			{#if counts}
				<span class="kp-sp"></span>
				<span class="kp-facts kp-facts--sum">
					<span><b>{counts.placed}</b> placed</span>
					<span><b>{counts.notPlaced}</b> not placed</span>
					<span><b>{counts.without}</b> without 3D</span>
				</span>
			{/if}
		</summary>
		{#if !advOpen}
			<!-- the 3D editor loads when opened -->
		{:else if data.model}
			<div class="kp-body">
				{#key data.model.version + String(data.model.hardwareUrl)}
					<PlacementEditor
						templateId={data.template.id}
						model={data.model}
						parts={data.parts}
						variantGroups={data.variantGroups}
					/>
				{/key}
			</div>
		{:else}
			<p class="muted kp-none">The 3D chair is not installed yet, so there is nothing to place.</p>
		{/if}
	</details>
</section>

<style>
	.kp-page {
		display: grid;
		gap: var(--sp-6);
		min-width: 0;
	}
	.kp-crumb {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2);
		margin-bottom: calc(-1 * var(--sp-3));
	}
	.kp-ph {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-1) var(--sp-7);
	}
	.kp-ph h1 {
		margin: 0;
	}
	.kp-ph .kp-facts {
		margin-left: auto;
	}
	.kp-facts {
		display: inline-flex;
		flex-wrap: wrap;
		font-size: var(--fs-md);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.kp-facts--sum {
		font-size: var(--fs-sm);
	}
	.kp-facts b {
		color: var(--ink);
		font-weight: 600;
	}
	.kp-facts > span {
		white-space: nowrap;
	}
	.kp-facts > span + span::before {
		content: '·';
		margin: 0 var(--sp-3);
	}
	.kp-sp {
		flex: 1;
	}
	.kp-adv summary {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-1) var(--sp-4);
		padding: var(--sp-4) var(--sp-7);
		min-height: 44px;
		cursor: pointer;
		list-style: none;
	}
	.kp-adv summary::-webkit-details-marker {
		display: none;
	}
	.kp-adv summary h2 {
		margin: 0;
	}
	.kp-chev {
		display: inline-flex;
		color: var(--muted);
		transition: rotate 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	.kp-adv[open] .kp-chev {
		rotate: 90deg;
	}
	@media (prefers-reduced-motion: reduce) {
		.kp-chev {
			transition: none;
		}
	}
	.kp-body,
	.kp-none {
		border-top: 1px solid var(--line);
		margin: 0;
	}
	.kp-none {
		padding: var(--sp-5) var(--sp-7);
	}
	@media (max-width: 760px) {
		.kp-ph .kp-facts {
			margin-left: 0;
			width: 100%;
			font-size: var(--fs-sm);
		}
		.kp-adv .kp-sp {
			display: none;
		}
		.kp-facts--sum {
			width: 100%;
		}
	}
</style>
