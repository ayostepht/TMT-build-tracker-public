<script lang="ts">
	import { fmtRemaining } from '#lib/printers/status.ts';
	import Icon from './Icon.svelte';

	/**
	 * One line of icon + value pairs for a printer: layer, time left, nozzle, bed, chamber. A value
	 * the printer does not report is left out. Each pair has an accessible name (hidden text) and a
	 * `title` for hover; the icons are decoration. Shared by the live block in a build's Now card
	 * and by the printer cards on the Printers page.
	 */
	let {
		layer = undefined,
		totalLayers = undefined,
		remainingSec = undefined,
		nozzleC = undefined,
		nozzles = undefined,
		bedC = undefined,
		chamberC = undefined,
		idLayer = undefined,
		idLeft = undefined,
		idNozzle = undefined,
		idChamber = undefined
	}: {
		layer?: number;
		totalLayers?: number;
		remainingSec?: number;
		nozzleC?: number;
		nozzles?: { c?: number | null; active?: boolean }[];
		bedC?: number;
		chamberC?: number;
		/** data-testid for each pair (callers keep their old ids). */
		idLayer?: string;
		idLeft?: string;
		idNozzle?: string;
		idChamber?: string;
	} = $props();

	const deg = (v: number) => `${Math.round(v)}°`;
	const left = $derived(remainingSec === undefined ? '' : fmtRemaining(remainingSec));
	const multi = $derived(nozzles && nozzles.length > 1 ? nozzles : null);
	const any = $derived(
		totalLayers ||
			left ||
			multi ||
			nozzleC !== undefined ||
			bedC !== undefined ||
			chamberC !== undefined
	);
</script>

{#if any}
	<div class="pst" data-testid="printer-stats">
		{#if layer !== undefined && totalLayers}
			<span class="pst-i" title="Layer {layer} of {totalLayers}" data-testid={idLayer}
				><Icon name="layers" size={15} /><span aria-hidden="true"
					>{layer}<small>/{totalLayers}</small></span
				><span class="sr-only">Layer {layer} of {totalLayers}</span></span
			>
		{:else if totalLayers}
			<span class="pst-i" title="{totalLayers} layers" data-testid={idLayer}
				><Icon name="layers" size={15} /><span aria-hidden="true">{totalLayers}</span><span
					class="sr-only">{totalLayers} layers</span
				></span
			>
		{/if}
		{#if left}
			<span class="pst-i" title="{left} left" data-testid={idLeft}
				><Icon name="clock" size={15} /><span aria-hidden="true">{left}</span><span class="sr-only"
					>{left} left</span
				></span
			>
		{/if}
		{#if multi}
			{#each multi as n, i (i)}
				{@const t = n.c == null ? '–' : deg(n.c)}
				{@const nm = `Nozzle T${i + 1}${n.active ? ' (in use)' : ''}`}
				<span
					class="pst-i"
					class:pst-act={n.active}
					title={nm}
					data-testid={idNozzle}
					data-active={n.active ? 'true' : 'false'}
					><Icon name="nozzle" size={15} /><span aria-hidden="true">T{i + 1} {t}</span><span
						class="sr-only">{nm} {n.c == null ? 'unknown' : `${Math.round(n.c)} degrees`}</span
					></span
				>
			{/each}
		{:else if nozzleC !== undefined}
			<span class="pst-i" title="Nozzle {deg(nozzleC)}"
				><Icon name="nozzle" size={15} /><span aria-hidden="true">{deg(nozzleC)}</span><span
					class="sr-only">Nozzle {Math.round(nozzleC)} degrees</span
				></span
			>
		{/if}
		{#if bedC !== undefined}
			<span class="pst-i" title="Bed {deg(bedC)}"
				><Icon name="bed" size={15} /><span aria-hidden="true">{deg(bedC)}</span><span
					class="sr-only">Bed {Math.round(bedC)} degrees</span
				></span
			>
		{/if}
		{#if chamberC !== undefined}
			<span class="pst-i" title="Chamber {deg(chamberC)}" data-testid={idChamber}
				><Icon name="chamber" size={15} /><span aria-hidden="true">{deg(chamberC)}</span><span
					class="sr-only">Chamber {Math.round(chamberC)} degrees</span
				></span
			>
		{/if}
	</div>
{/if}

<style>
	.pst {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-1) var(--sp-5);
		min-width: 0;
		font-size: var(--fs-sm);
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}
	.pst-i {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	.pst-i :global(.icon) {
		color: var(--muted);
	}
	.pst-i small {
		font-size: inherit;
		color: var(--muted);
	}
	.pst-act {
		font-weight: 600;
	}
</style>
