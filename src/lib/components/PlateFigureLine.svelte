<script lang="ts">
	import { figureItems, figureLine } from '#lib/domain/printer-figures.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	/** "9 h 24 min on Garage Centauri · 7 h 48 min on P1S": shown when a plate has times for two or more printers. */
	let { plate }: { plate: Plate } = $props();
	const ctx = getBuildCtx();
	const line = $derived(figureLine(figureItems(plate, ctx.view.planPrinters ?? [])));
</script>

{#if line}<span class="pfl meta num" data-testid="plate-figure-line">{line}</span>{/if}

<style>
	.pfl {
		overflow-wrap: anywhere;
		min-width: 0;
	}
	@media (max-width: 760px) {
		.pfl {
			flex: 1 1 100%;
		}
	}
</style>
