<script lang="ts">
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import StartOnPrinter from './StartOnPrinter.svelte';
	import { durLabel, startTarget, whenLabel } from './plan-view.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';

	/**
	 * "Next up" on the Print tab's Parts view: what the live plan says each printer prints next, so a maker
	 * at the printer does not have to open the Plan view. One line per printer (at most two; the rest is
	 * "+N more printers", which opens the Plan view). "Start…" only on a printer that is free now, for
	 * editors and owners. Test ids: `next-up`, `next-up-row`, `next-up-plate`, `next-up-start`,
	 * `next-up-more`. Nothing here ever sends anything to a printer.
	 */
	let {
		live,
		onplate,
		onmore
	}: { live: PlanLive; onplate: (plate: number) => void; onmore: () => void } = $props();
	const MAX = 2;
	const ctx = getBuildCtx();
	const rows = $derived(live.cards.filter((c) => c.lane.rows.length));
	const shown = $derived(rows.slice(0, MAX));
	const plateText = (r: PlanRow) =>
		r.label.toLowerCase().startsWith('plate') ? r.label : `Plate ${r.plate} · ${r.label}`;
	const rest = $derived(rows.length - shown.length);

	let startFor = $state<{
		plate: number;
		slugs: string[];
		label: string;
		printerId: string;
	} | null>(null);
	let startOpen = $state(false);
	function start(row: PlanRow, printerId: string) {
		const pl = ctx.view.plates.find((p) => p.number === row.plate);
		if (!pl) return;
		const t = startTarget(ctx.view, pl, row.unitKey);
		if (!t.slugs.length) return;
		startFor = { plate: pl.number, slugs: t.slugs, label: t.label, printerId };
		startOpen = true;
	}
</script>

{#if rows.length}
	<section class="nu" data-testid="next-up" aria-label="Next up, from the plan">
		<h2 class="nu-h">Next up</h2>
		<ul class="nu-list">
			{#each shown as c (c.lane.printerId)}
				{@const r = c.lane.rows[0]}
				<li class="nu-row" data-testid="next-up-row" data-printer={c.lane.printerId}>
					<span class="nu-main">
						<span class="nu-printer">{c.lane.name}</span>
						<button
							type="button"
							class="nu-plate"
							data-testid="next-up-plate"
							data-plate={r.plate}
							onclick={() => onplate(r.plate)}>{plateText(r)}</button
						>
						<span class="nu-muted">{durLabel(r.end - r.start)}{r.approx ? ' (about)' : ''}</span>
					</span>
					<span class="nu-when nu-muted">
						{r.start <= live.tick + 60_000
							? 'start now'
							: `start ${whenLabel(r.start, live.tick, live.tz)}`} · done {whenLabel(
							r.end,
							live.tick,
							live.tz
						)}
					</span>
					{#if c.canStart && ctx.canEdit && ctx.view.build.kind === 'build'}
						<button
							class="btn go sm nu-go"
							type="button"
							data-testid="next-up-start"
							onclick={() => start(r, c.lane.printerId)}
							>Start… <span class="btn-arrow" aria-hidden="true">→</span></button
						>
					{/if}
				</li>
			{/each}
		</ul>
		<div class="nu-foot">
			{#if live.changes.length}
				<button type="button" class="nu-changed" data-testid="next-up-changed" onclick={onmore}
					>Plan changed: review</button
				>
			{/if}
			{#if rest > 0}
				<button
					type="button"
					class="btn sm ghost nu-more"
					data-testid="next-up-more"
					onclick={onmore}>+{rest} more printer{rest === 1 ? '' : 's'}</button
				>
			{/if}
		</div>
	</section>
	{#if ctx.canEdit && startFor}
		<StartOnPrinter
			bind:open={startOpen}
			slugs={startFor.slugs}
			plateNumber={startFor.plate}
			label={startFor.label}
			preselect={startFor.printerId}
		/>
	{/if}
{/if}

<style>
	.nu {
		display: grid;
		gap: var(--sp-3);
		margin: 0 0 var(--sp-6);
		padding: var(--sp-5) var(--sp-6);
		border: 1px solid var(--line);
		border-radius: var(--r-xl);
		background: var(--card);
	}
	.nu-h {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-base);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
	}
	.nu-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.nu-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-1) var(--sp-6);
		font-size: var(--fs-sm);
	}
	.nu-main {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--sp-1) var(--sp-4);
		min-width: 0;
	}
	.nu-printer {
		font-weight: 600;
	}
	.nu-plate {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		font-weight: 600;
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}
	.nu-muted {
		color: var(--muted);
	}
	.nu-go {
		margin-left: auto;
	}
	.nu-changed {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		justify-self: start;
		font: inherit;
		font-size: var(--fs-sm);
		font-weight: 600;
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}
	.nu-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2) var(--sp-8);
	}
	.nu-foot:empty {
		display: none;
	}
	.nu-more {
		justify-self: start;
	}
</style>
