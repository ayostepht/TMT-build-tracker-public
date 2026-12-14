<script lang="ts">
	import Icon from './Icon.svelte';
	import {
		fmt,
		fmtH,
		MAX_RUNS,
		minPlateRuns,
		plateGrams,
		plateWholeWins
	} from '#lib/domain/index.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import { setPlateRuns } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	/**
	 * "Number of prints for this plate": how many times the plate goes on the printer. The plate's total
	 * time and filament stay; each print becomes the total divided by the new number (the server
	 * re-splits what it stores). Prints already logged count: the number cannot go below them. The
	 * caller offers it only where `plateRunsBlocker` is null.
	 *
	 * Test ids: `plate-runs-sheet`, `plate-runs-input`, `plate-runs-each` (the per-print line),
	 * `plate-runs-hint`, `plate-runs-save`.
	 */
	let { open = $bindable(false), plate }: { open?: boolean; plate: Plate } = $props();
	const ctx = getBuildCtx();
	const uid = $props.id();

	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;
	let text = $state('');
	let busy = $state(false);

	const min = $derived(minPlateRuns(ctx.view, plate));
	const logged = $derived(plateWholeWins(ctx.view, plate));
	const value = $derived(/^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : null);
	const valid = $derived(value !== null && value >= min && value <= MAX_RUNS);
	const changed = $derived(valid && value !== plate.runs);

	// The plate's totals, which stay as they are.
	const totalSec = $derived(plate.estSeconds ? plate.estSeconds * plate.runs : 0);
	const gi = $derived(plateGrams(ctx.view, plate));
	const each = $derived.by(() => {
		if (!valid || !value || (!totalSec && !(gi.total > 0))) return '';
		const bits: string[] = [];
		if (totalSec) bits.push(`about ${fmtH(totalSec / value)}`);
		if (gi.total > 0) bits.push(`${fmt(gi.total / value)} g`);
		return `Each of the ${value} print${value === 1 ? '' : 's'}: ${bits.join(' and ')}.`;
	});
	// "16 pieces: about 4 per print" only when the plate's one multi-piece part says how many it has.
	const pieceHint = $derived.by(() => {
		const multi = plate.parts
			.map((s) => ctx.view.parts.find((p) => p.slug === s))
			.filter((p) => p && p.components.length >= 2);
		if (multi.length !== 1 || !valid || !value) return '';
		const n = multi[0]!.components.length;
		const per = Math.round((n / value) * 10) / 10;
		return `${n} pieces: about ${per} per print.`;
	});

	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			text = String(plate.runs);
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	async function save(e: Event) {
		e.preventDefault();
		if (busy || !valid || value === null) return;
		if (value === plate.runs) {
			open = false;
			return;
		}
		busy = true;
		const ok = await ctx.act(() => setPlateRuns(ctx.id, plate.number, value));
		busy = false;
		if (ok) open = false;
	}
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-t"
	data-testid="plate-runs-sheet"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<form class="prs" onsubmit={save} novalidate>
			<header class="ds-modal__head prs-head">
				<h2 id="{uid}-t">Number of prints for plate {plate.number}</h2>
				<button
					class="prs-x ds-hit"
					type="button"
					aria-label="Cancel"
					onclick={() => (open = false)}><Icon name="close" size={22} /></button
				>
			</header>
			<div class="ds-modal__body prs-body">
				<p class="prs-lead">
					How many times this plate goes on the printer. Prints can hold different numbers of parts;
					the plate's total time and filament stay the same and are shared out between the prints.
				</p>
				<label class="field" for="{uid}-n"
					>Number of prints
					<input
						id="{uid}-n"
						type="text"
						inputmode="numeric"
						autocomplete="off"
						data-testid="plate-runs-input"
						aria-invalid={!valid}
						aria-describedby="{uid}-h"
						bind:value={text}
					/>
				</label>
				<p class="meta prs-hint" id="{uid}-h" data-testid="plate-runs-hint">
					{#if logged > 0}{logged} print{logged === 1 ? '' : 's'} already logged, so at least {min}.
					{/if}From {min} to {MAX_RUNS}. Now {plate.runs}.
				</p>
				{#if valid && (each || pieceHint)}
					<p class="prs-each num" data-testid="plate-runs-each">{each} {pieceHint}</p>
				{:else if !valid && text.trim()}
					<p class="prs-err" role="alert">Enter a whole number from {min} to {MAX_RUNS}.</p>
				{/if}
				{#if ctx.error}<p class="prs-err" role="alert">{ctx.error}</p>{/if}
			</div>
			<footer class="ds-modal__foot prs-foot">
				<button
					class="btn primary"
					type="submit"
					data-testid="plate-runs-save"
					disabled={!valid || busy}>{changed ? 'Save' : 'Done'}</button
				>
				<button class="btn ghost" type="button" onclick={() => (open = false)}>Cancel</button>
			</footer>
		</form>
	{/if}
</dialog>

<style>
	.prs-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.prs-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.prs-x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 0;
		background: transparent;
		color: var(--muted);
		font-size: var(--fs-xl);
		line-height: 1;
		padding: var(--sp-2) var(--sp-5);
		cursor: pointer;
	}
	.prs-body {
		display: grid;
		gap: var(--sp-5);
	}
	.prs-lead,
	.prs-hint,
	.prs-each,
	.prs-err {
		margin: 0;
	}
	.prs-lead {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.prs-each {
		font-weight: 600;
	}
	.prs-err {
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.prs-body :global(label.field input) {
		max-width: 8rem;
	}
	.prs-foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
	@media (max-width: 760px) {
		.prs-foot :global(.btn) {
			flex: 1 1 100%;
			min-height: 44px;
		}
	}
</style>
