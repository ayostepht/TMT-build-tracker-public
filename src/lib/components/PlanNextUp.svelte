<script lang="ts">
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import InfoTip from './InfoTip.svelte';
	import StartOnPrinter from './StartOnPrinter.svelte';
	import { durLabel, startTarget, whenLabel } from './plan-view.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';

	/**
	 * "Next up" on the Print tab's Parts view, one plain line under the toolbar (no card): what the live
	 * plan says each printer prints next, so a maker at the printer does not have to open the Plan view.
	 * One line per printer (at most two; the rest is "+N more printers", which opens the Plan view); how
	 * long it takes and when it is done sit behind the line's InfoTip. "Start…" only on a printer that is free now, for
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
		<ul class="nu-list">
			{#each shown as c (c.lane.printerId)}
				{@const r = c.lane.rows[0]}
				<li class="nu-row" data-testid="next-up-row" data-printer={c.lane.printerId}>
					<span class="nu-main">
						<span class="nu-muted">Next up on {c.lane.name}:</span>
						<span
							role="button"
							tabindex="0"
							class="nu-plate"
							data-testid="next-up-plate"
							data-plate={r.plate}
							onclick={() => onplate(r.plate)}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									onplate(r.plate);
								}
							}}>{plateText(r)}</span
						>
						<span class="nu-tail"
							><span class="nu-muted"
								>{r.start <= live.tick + 60_000
									? 'start now'
									: `start ${whenLabel(r.start, live.tick, live.tz)}`}</span
							>
							<InfoTip label="About next up on {c.lane.name}">
								<p>
									{durLabel(r.end - r.start)}{r.approx ? ' (about)' : ''}, done {whenLabel(
										r.end,
										live.tick,
										live.tz
									)}. This is the plan's next plate for the printer.
								</p>
							</InfoTip></span
						>
					</span>
					{#if c.canStart && ctx.canEdit && ctx.view.build.kind === 'build'}
						<button
							class="btn sm nu-go"
							type="button"
							data-testid="next-up-start"
							onclick={() => start(r, c.lane.printerId)}>Start…</button
						>
					{/if}
				</li>
			{/each}
		</ul>
		{#if rest > 0}
			<button type="button" class="nu-more" data-testid="next-up-more" onclick={onmore}
				>+{rest} more printer{rest === 1 ? '' : 's'}</button
			>
		{/if}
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
		gap: var(--sp-1);
		margin: 0 0 var(--sp-4);
		font-size: var(--fs-md);
	}
	.nu-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-1);
	}
	.nu-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-1) var(--sp-5);
	}
	/* Reads as one sentence that wraps like text; the InfoTip sits at its end. */
	.nu-main {
		display: block;
		min-width: 0;
	}
	.nu-tail {
		white-space: nowrap;
	}
	.nu-plate {
		font-weight: 600;
		color: var(--ink);
		text-align: left;
		text-decoration: underline;
		text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
		text-underline-offset: 2px;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		.nu-plate {
			position: relative;
		}
		.nu-plate::after {
			content: '';
			position: absolute;
			inset-inline: 0;
			top: 50%;
			height: 44px;
			transform: translateY(-50%);
		}
	}
	.nu-muted {
		color: var(--muted);
	}
	.nu-more {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		color: var(--accent);
		justify-self: start;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		.nu-more {
			min-height: 44px;
		}
	}
</style>
