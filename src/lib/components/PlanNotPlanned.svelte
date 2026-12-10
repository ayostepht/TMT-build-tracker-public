<script lang="ts">
	import type { PlanLive } from './plan-live.svelte.ts';

	/** "Can't plan" (with the reason) and "Not planned: too far out" (the planner's 365-day safety cap). Test ids: `plan-cant`, `plan-beyond`. */
	let { live }: { live: PlanLive } = $props();
	const plan = $derived(live.plan);
</script>

{#if plan.unplaced.length}
	<section class="plv-miss" data-testid="plan-cant" aria-labelledby="plv-cant">
		<h3 id="plv-cant">Can't plan</h3>
		<ul>
			{#each plan.unplaced as m (m.unitKey)}
				<li data-plate={m.plate}><strong>{m.label}</strong>: {m.reason}</li>
			{/each}
		</ul>
	</section>
{/if}
{#if plan.beyondHorizon.length}
	<section class="plv-miss" data-testid="plan-beyond" aria-labelledby="plv-beyond">
		<h3 id="plv-beyond">Not planned: too far out</h3>
		<ul>
			{#each plan.beyondHorizon as m (m.unitKey)}
				<li data-plate={m.plate}><strong>{m.label}</strong>: {m.reason}</li>
			{/each}
		</ul>
	</section>
{/if}
{#if !plan.unplaced.length && !plan.beyondHorizon.length}
	<p class="pnp-none" data-testid="plan-notplanned-none">
		Every plate that can be planned is planned.
	</p>
{/if}

<style>
	.pnp-none {
		margin: 0;
		color: var(--muted);
	}
	.plv-miss h3 {
		margin: 0 0 var(--sp-3);
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.plv-miss ul {
		margin: 0;
		padding-left: var(--sp-9);
		display: grid;
		gap: var(--sp-2);
		font-size: var(--fs-sm);
	}
</style>
