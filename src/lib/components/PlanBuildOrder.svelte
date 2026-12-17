<script lang="ts">
	import { putPlanOrder } from '#lib/client/api.ts';
	import { page } from '$app/state';
	import { getBuildCtx } from './build-context.svelte.ts';
	import { DEMO_PLAN_NOTE } from './plan-view.ts';
	import type { PlanLive } from './plan-live.svelte.ts';

	/**
	 * "Builds in this plan" (one shared plan per workspace): the workspace's active builds in priority
	 * order, the first gets the printers first and the others fill the gaps it leaves. Shown only when
	 * more than one build is in the plan. Editors and owners reorder with the up and down buttons (saved
	 * as the workspace's plan order; every open Plan view re-plans); viewers read the list.
	 * Test ids: `plan-builds`, `plan-build`, `plan-build-up`, `plan-build-down`.
	 */
	let { live }: { live: PlanLive } = $props();
	const ctx = getBuildCtx();
	const order = $derived(live.order ?? []);
	// The server refuses a demo sandbox user the build order.
	const isDemo = $derived((page.data as { isDemo?: boolean }).isDemo === true);
	const canEdit = $derived(ctx.canEdit && ctx.view.build.kind === 'build' && !isDemo);
	let busy = $state(false);

	async function move(i: number, by: -1 | 1) {
		const j = i + by;
		if (busy || j < 0 || j >= order.length) return;
		const ids = order.map((b) => b.id);
		[ids[i], ids[j]] = [ids[j], ids[i]];
		busy = true;
		await ctx.act(() => putPlanOrder(ctx.view.build.organizationId, ids));
		await live.refresh();
		busy = false;
	}
</script>

{#if order.length > 1}
	<section class="pbo" data-testid="plan-builds" aria-labelledby="pbo-t">
		<h3 id="pbo-t">Builds in this plan</h3>
		<p class="pbo-lead">
			The first build gets the printers first; the others fill the time it leaves free.
		</p>
		{#if isDemo}<p class="pbo-lead" data-testid="plan-demo-note" role="note">
				{DEMO_PLAN_NOTE}
			</p>{/if}
		<ol class="pbo-list">
			{#each order as b, i (b.id)}
				<li class="pbo-item" data-testid="plan-build" data-build={b.id}>
					<span class="pbo-n" aria-hidden="true">{i + 1}</span>
					<span class="pbo-name"
						>{b.name}{#if b.self}<span class="pbo-self">(this build)</span>{/if}</span
					>
					{#if canEdit}
						<span class="pbo-btns">
							<button
								class="btn sm ghost"
								type="button"
								data-testid="plan-build-up"
								aria-label={`Move ${b.name} up`}
								disabled={busy || i === 0}
								onclick={() => move(i, -1)}>Up</button
							>
							<button
								class="btn sm ghost"
								type="button"
								data-testid="plan-build-down"
								aria-label={`Move ${b.name} down`}
								disabled={busy || i === order.length - 1}
								onclick={() => move(i, 1)}>Down</button
							>
						</span>
					{/if}
				</li>
			{/each}
		</ol>
		{#if live.othersTruncated}
			<p class="pbo-lead">Only the first builds are planned together; later ones are left out.</p>
		{/if}
	</section>
{/if}

<style>
	.pbo {
		display: grid;
		gap: var(--sp-3);
	}
	.pbo h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.pbo-lead {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pbo-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
	}
	.pbo-item {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
		min-width: 0;
	}
	.pbo-n {
		flex: none;
		width: 1.6em;
		text-align: center;
		font-family: var(--f-mono);
		color: var(--muted);
	}
	.pbo-name {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.pbo-self {
		margin-left: 0.3em;
		color: var(--muted);
	}
	.pbo-btns {
		display: flex;
		gap: var(--sp-2);
		flex: none;
	}
</style>
