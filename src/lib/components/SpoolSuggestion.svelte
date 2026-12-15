<script lang="ts">
	import { stockKg } from '#lib/domain/index.ts';
	import { updateFilament } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	/**
	 * A new build starts with no stock entered, so the kit's recommended count is offered here as a
	 * suggestion. One tap saves it as the starting spools; gone once any stock is entered.
	 * Not shown for drafts, viewers or Not on hand colors.
	 */
	let { role }: { role: string } = $props();

	const ctx = getBuildCtx();
	const f = $derived(ctx.view.filaments.find((x) => x.key === role));
	const n = $derived(f?.recommendedSpools ?? 0);
	const show = $derived(
		!!f &&
			n > 0 &&
			ctx.canEdit &&
			ctx.view.build.kind !== 'draft' &&
			!f.notOnHand &&
			stockKg(f) <= 0
	);
	let busy = $state(false);
	async function use() {
		busy = true;
		await ctx.act(() => updateFilament(ctx.id, role, { spools: n }));
		busy = false;
	}
</script>

{#if show}
	<span class="spool-sug" data-testid="spool-suggestion">
		<span class="muted">Need about {n} {n === 1 ? 'spool' : 'spools'}</span>
		<button
			type="button"
			class="btn sm"
			data-testid="spool-suggestion-use"
			disabled={busy}
			aria-label="I have {n} {n === 1 ? 'spool' : 'spools'} of this color"
			onclick={use}>I have {n}</button
		>
	</span>
{/if}

<style>
	.spool-sug {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2) var(--sp-4);
		font-size: var(--fs-sm);
	}
	@media (pointer: coarse) {
		.spool-sug :global(.btn) {
			min-height: 44px;
		}
	}
</style>
