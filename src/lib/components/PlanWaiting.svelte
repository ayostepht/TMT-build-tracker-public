<script lang="ts">
	import { setFilamentOnHand } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import FilamentOnHand from './FilamentOnHand.svelte';
	import type { PlanLive } from './plan-live.svelte.ts';
	import Swatch from './Swatch.svelte';
	import { calendarDayLabel, moreSpools, shortLine, waitGroups } from './plan-view.ts';

	/**
	 * "Waiting for filament": the plates the plan leaves out until the colour is there, grouped by colour,
	 * with the Not on hand switch (editors) and a jump to the plate (`onplate`). Test ids: `plan-waiting`,
	 * `plan-wait-group`, `plan-wait-mark`, `plan-wait-state`, `plan-wait-short`, `plan-wait-line`,
	 * `plan-wait-row`, `plan-wait-plate`.
	 */
	let { live, onplate }: { live: PlanLive; onplate?: (plate: number) => void } = $props();
	const ctx = getBuildCtx();
	const groups = $derived(waitGroups(live.plan.waiting, ctx.view));
	let busy = $state(false);
	async function markNotOnHand(role: string) {
		if (busy) return;
		busy = true;
		await ctx.act(() => setFilamentOnHand(ctx.id, role, { notOnHand: true, backOn: null }));
		busy = false;
	}
</script>

{#if groups.length}
	<section class="plv-miss" data-testid="plan-waiting" aria-labelledby="plv-waiting">
		<h3 id="plv-waiting">Waiting for filament</h3>
		<p class="plv-note">
			Left out of the plan until the filament is there. The plan skips prints that need it until
			it's back.
		</p>
		<ul class="plv-wg">
			{#each groups as g (g.key)}
				<li
					class="plv-wgrp"
					data-testid="plan-wait-group"
					data-role={g.role}
					data-kind={g.held || g.notOnHand ? 'not-on-hand' : 'stock'}
				>
					<div class="plv-wg-h">
						<Swatch hex={g.hex} tpu={g.tpu} />
						<strong>{g.label}</strong>
						{#if ctx.canEdit && !g.notOnHand && !g.held}
							<button
								class="plv-wg-mark"
								type="button"
								data-testid="plan-wait-mark"
								disabled={busy}
								onclick={() => markNotOnHand(g.role)}>Mark not on hand</button
							>
						{/if}
						{#if g.notOnHand}
							<span class="plv-wg-tag" data-testid="plan-wait-state"
								>Not on hand{g.backOn ? `, back ${calendarDayLabel(g.backOn)}` : ''}</span
							>
						{/if}
					</div>
					{#if g.short}
						<p class="plv-wg-short" data-testid="plan-wait-short">
							{shortLine(g)}.
							{moreSpools(g.needG - g.leftG)}
						</p>
					{/if}
					{#if ctx.canEdit && g.notOnHand}
						<FilamentOnHand role={g.role} compact />
					{/if}
					<p class="plv-wg-line" data-testid="plan-wait-line">
						{g.plates.length}
						{g.plates.length === 1 ? 'plate waits' : 'plates wait'}:
						{#each g.plates.slice(0, 3) as p, i (p.plate)}{i ? ', ' : ' '}<button
								type="button"
								class="plv-wg-plate"
								data-testid="plan-wait-plate"
								data-plate={p.plate}
								onclick={() => onplate?.(p.plate)}>{p.name}</button
							>{#if p.also.length}<span class="plv-muted">
									(also {p.also.join(', ')})</span
								>{/if}{/each}{#if g.plates.length > 3}, +{g.plates.length - 3} more{/if}
					</p>
					{#if g.plates.length > 3}
						<details class="plv-wg-all">
							<summary>Show all {g.plates.length}</summary>
							<ul>
								{#each g.plates as p (p.plate)}
									<li data-testid="plan-wait-row" data-plate={p.plate}>
										<button
											type="button"
											class="plv-wg-plate"
											data-testid="plan-wait-plate"
											data-plate={p.plate}
											onclick={() => onplate?.(p.plate)}>{p.name}</button
										>{#if p.also.length}
											<span class="plv-muted"> (also {p.also.join(', ')})</span>{/if}
									</li>
								{/each}
							</ul>
						</details>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{:else}
	<p class="plv-note" data-testid="plan-waiting-none">Nothing is waiting for filament.</p>
{/if}

<style>
	.plv-note,
	.plv-muted {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.plv-miss h3 {
		margin: 0 0 var(--sp-3);
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.plv-wg {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-6);
	}
	.plv-wgrp {
		display: grid;
		gap: var(--sp-2);
		padding: var(--sp-5) var(--sp-8);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		min-width: 0;
	}
	.plv-wg-h {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2) var(--sp-4);
		font-size: var(--fs-base);
	}
	.plv-wg-tag {
		font-size: var(--fs-xs);
		font-weight: 600;
		color: var(--warn);
		background: var(--warn-soft);
		border-radius: var(--r-pill, 999px);
		padding: 2px var(--sp-4);
	}
	.plv-wg-short,
	.plv-wg-line {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.plv-wg-line {
		color: var(--muted);
	}
	.plv-wg-mark {
		order: 3;
		margin-left: auto;
		background: none;
		border: 0;
		padding: 0;
		min-height: 28px;
		font: inherit;
		font-size: var(--fs-sm);
		color: var(--ink);
		text-decoration: underline;
		cursor: pointer;
	}
	.plv-wg-all summary {
		cursor: pointer;
		font-size: var(--fs-sm);
	}
	.plv-wg-all ul {
		list-style: none;
		margin: var(--sp-2) 0 0;
		padding: 0;
		display: grid;
		gap: var(--sp-1);
		font-size: var(--fs-sm);
	}
	.plv-wg-plate {
		background: none;
		border: 0;
		padding: 2px 0;
		font: inherit;
		color: var(--ink);
		text-decoration: underline;
		cursor: pointer;
	}
</style>
