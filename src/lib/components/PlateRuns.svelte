<script lang="ts">
	import { plateRunsBlocker, plateWholeWins } from '#lib/domain/index.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import PlateRunsSheet from './PlateRunsSheet.svelte';

	/**
	 * How many times a plate is printed and how far along it is, in the plate's heading on the Print
	 * tab: "Print 2 times · 1 of 2 done". Editors get it as a badge that opens the "Number of prints
	 * for this plate" sheet; viewers (and a plate whose count is fixed: `plateRunsBlocker`) see the
	 * text only. Nothing for a plate that prints once, or whose parts print in runs of their own (the
	 * rims: each part row says "Print 1 of 2"). `variant="change"` (the Files tab's plate card, which
	 * has its own "Print N times" label) renders only the small button that opens the sheet.
	 */
	let {
		plate,
		variant = 'heading',
		plain = false
	}: { plate: Plate; variant?: 'heading' | 'change'; plain?: boolean } = $props();
	const ctx = getBuildCtx();
	let open = $state(false);

	const done = $derived(
		plate.parts.every((s) => ctx.view.state[s]?.status === 'Printed')
			? plate.runs
			: Math.min(plateWholeWins(ctx.view, plate), plate.runs)
	);
	const label = $derived(`Print ${plate.runs} times · ${done} of ${plate.runs} done`);
	const blocker = $derived(plateRunsBlocker(ctx.view, plate));
</script>

{#if !plate.perPartRuns && plate.runs > 1}
	{#if variant === 'change'}
		{#if ctx.canEdit && !blocker}
			<button
				class="btn sm ghost"
				type="button"
				data-testid="plate-runs-change"
				aria-label="Change the number of prints for plate {plate.number}"
				onclick={() => (open = true)}>Change</button
			>
			<PlateRunsSheet bind:open {plate} />
		{/if}
	{:else if ctx.canEdit && !blocker}
		<button
			class={plain ? 'plate-runs-plain' : 'pill-link plate-runs-pill'}
			type="button"
			data-testid="plate-runs"
			title="Change the number of prints for plate {plate.number}"
			aria-label="{label}. Change the number of prints for plate {plate.number}"
			onclick={() => (open = true)}>{label}</button
		>
		<PlateRunsSheet bind:open {plate} />
	{:else}
		<span class="meta num plate-runs-text" data-testid="plate-runs" title={blocker ?? undefined}
			>{label}</span
		>
	{/if}
{/if}

<style>
	.plate-runs-text {
		font-weight: 600;
	}
	.plate-runs-plain {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		font-weight: 600;
		color: var(--ink);
		text-decoration: underline;
		text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
		text-underline-offset: 2px;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		.plate-runs-plain {
			position: relative;
		}
		.plate-runs-plain::after {
			content: '';
			position: absolute;
			inset-inline: 0;
			top: 50%;
			height: 44px;
			transform: translateY(-50%);
		}
	}
</style>
