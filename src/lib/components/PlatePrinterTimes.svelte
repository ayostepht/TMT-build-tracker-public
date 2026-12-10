<script lang="ts">
	import { setPrinterTime } from '#lib/client/api.ts';
	import { fmtHMin } from '#lib/domain/printer-figures.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import SlicerTimeInput from './SlicerTimeInput.svelte';

	/**
	 * "Per printer": the plate's time on each workspace printer, typed from the slicer (Phase 2b of the print
	 * planner). A time read from a file sliced for that printer is shown with its file name; typing over it
	 * makes it yours. Never changes the plate itself.
	 */
	let { plate }: { plate: Plate } = $props();
	const ctx = getBuildCtx();
	const printers = $derived(ctx.view.planPrinters ?? []);
	const count = $derived(
		printers.filter((p) => (plate.printerFigures?.[p.id]?.estSeconds ?? 0) > 0).length
	);
	const sourceOf = (id: string) => {
		const f = plate.printerFigures?.[id];
		if (!f?.estSeconds) return '';
		return f.source === 'user' ? 'typed' : `from ${f.fileName ?? 'a file'}`;
	};
	function save(id: string, seconds: number | null) {
		return ctx.act(() => setPrinterTime(ctx.id, plate.number, id, { seconds }));
	}
</script>

{#if printers.length}
	<details class="ppt" data-testid="per-printer-times">
		<summary>{count ? `Per printer (${count})` : 'Per printer'}</summary>
		<p class="meta">
			The time your slicer shows for one {plate.perPartRuns ? 'print' : 'run'} of this plate on each printer.
			Planning uses it for that printer.
		</p>
		<div class="ppt-rows">
			{#each printers as p (p.id)}
				<div class="ppt-row" data-testid="per-printer-row" data-printer={p.id}>
					<SlicerTimeInput
						label={p.name}
						value={plate.printerFigures?.[p.id]?.estSeconds ?? null}
						placeholder={plate.estSeconds ? fmtHMin(plate.estSeconds) : 'e.g. 9h 24m'}
						title="The time your slicer shows for this plate on {p.name}."
						onsave={(s) => save(p.id, s)}
					/>
					{#if sourceOf(p.id)}<span class="meta" data-testid="per-printer-source"
							>{sourceOf(p.id)}</span
						>{/if}
				</div>
			{/each}
		</div>
	</details>
{/if}

<style>
	.ppt {
		margin-bottom: var(--sp-6);
	}
	.ppt summary {
		cursor: pointer;
		font-size: var(--fs-sm);
		font-weight: 600;
		padding: var(--sp-2) 0;
	}
	.ppt p {
		margin: var(--sp-2) 0 var(--sp-4);
	}
	.ppt-rows {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4) var(--sp-7);
	}
	.ppt-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-4);
		min-width: 0;
	}
</style>
