<script lang="ts">
	import type { MoveFlow } from './plan-move-flow.svelte.ts';

	/**
	 * The confirm step of a move or swap that is allowed but not clean: a manual printer with no bed size, a
	 * filament marked not on hand, a printer another plate prefers. Lists the server's soft messages in plain
	 * words; "Move anyway" sends the same move again with `confirm`. Test ids: `plan-move-confirm`,
	 * `plan-move-confirm-issue`, `plan-move-confirm-go`, `plan-move-confirm-cancel`.
	 */
	let { flow }: { flow: MoveFlow } = $props();
	const uid = $props.id();
	let dlg = $state<HTMLDialogElement>();
	const p = $derived(flow.pending);
	// Kept while the dialog closes so its text does not blank out during the close.
	let last = $state<typeof flow.pending>(null);
	$effect(() => {
		if (p) last = p;
	});

	$effect(() => {
		if (!dlg) return;
		if (p && !dlg.open) dlg.showModal();
		else if (!p && dlg.open) dlg.close();
	});
	function onclose() {
		if (flow.pending) flow.cancel();
	}
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet pmc"
	aria-labelledby="{uid}-t"
	data-testid="plan-move-confirm"
	{onclose}
	onclick={(e) => e.target === dlg && flow.cancel()}
>
	{#if last}
		<header class="ds-modal__head">
			<h2 id="{uid}-t" class="pmc-t">{last.title}?</h2>
		</header>
		<div class="ds-modal__body pmc-body">
			<p class="pmc-lead">This is allowed, but check it first:</p>
			<ul class="pmc-list">
				{#each last.soft as i, n (n)}
					<li data-testid="plan-move-confirm-issue">{i.message}</li>
				{/each}
			</ul>
		</div>
		<footer class="ds-modal__foot">
			<button
				class="btn ghost"
				type="button"
				data-testid="plan-move-confirm-cancel"
				onclick={() => flow.cancel()}>Cancel</button
			>
			<button
				class="btn primary"
				type="button"
				data-testid="plan-move-confirm-go"
				disabled={flow.busy}
				onclick={() => void flow.confirm()}>{flow.busy ? 'Moving…' : last.action}</button
			>
		</footer>
	{/if}
</dialog>

<style>
	.pmc-t {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
		overflow-wrap: anywhere;
	}
	.pmc-body {
		display: grid;
		gap: var(--sp-4);
	}
	.pmc-lead {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pmc-list {
		margin: 0;
		padding-left: var(--sp-9);
		display: grid;
		gap: var(--sp-3);
	}
</style>
