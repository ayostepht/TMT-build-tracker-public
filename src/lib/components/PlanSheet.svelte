<script lang="ts">
	import type { Plate } from '#lib/domain/types.ts';
	import { assignPlanned, pinPlanned } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	/**
	 * "Plan for printer…": pick which workspace printer a plate is planned for (manual printers
	 * included), or "No planned printer". A label only: nothing is sent to a printer. One tap saves and
	 * closes. Test ids: `plan-sheet`, `plan-option` (one per printer, `data-printer`), `plan-none`.
	 */
	let {
		open = $bindable(false),
		plate,
		pin = false
	}: {
		open?: boolean;
		plate: Plate;
		/** The Plan view's "Move to…": the chosen printer is pinned, so the planner keeps it there. */
		pin?: boolean;
	} = $props();
	const ctx = getBuildCtx();
	const uid = $props.id();

	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;
	let busy = $state(false);
	const printers = $derived(ctx.view.planPrinters ?? []);
	const current = $derived(plate.plannedPrinterId ?? null);

	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	async function choose(printerId: string | null) {
		if (busy) return;
		if (printerId === current && (!pin || !printerId || plate.plannedPinned)) {
			open = false;
			return;
		}
		busy = true;
		const ok = await ctx.act(() =>
			pin && printerId
				? pinPlanned(ctx.id, [plate.number], printerId)
				: assignPlanned(ctx.id, [plate.number], printerId)
		);
		busy = false;
		if (ok) open = false;
	}
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-t"
	data-testid="plan-sheet"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<div class="pls">
			<header class="ds-modal__head pls-head">
				<h2 id="{uid}-t">
					{pin ? 'Move' : 'Plan'} plate {plate.number}
					{pin ? 'to' : 'for'} a printer
				</h2>
				<button class="pls-x" type="button" aria-label="Cancel" onclick={() => (open = false)}
					>×</button
				>
			</header>
			<div class="ds-modal__body pls-body">
				<p class="pls-lead">
					{pin
						? 'The plan keeps this plate on the printer you pick. '
						: 'Which printer this plate is going on. '}It is a plan for your team: nothing is sent
					to the printer.
				</p>
				<ul class="pls-list">
					{#each printers as p (p.id)}
						<li>
							<button
								class="btn pls-opt"
								type="button"
								aria-pressed={current === p.id}
								data-testid="plan-option"
								data-printer={p.id}
								disabled={busy}
								onclick={() => choose(p.id)}
							>
								<span>{p.name}</span>
								{#if p.manual}<small class="meta">not connected</small>{/if}
							</button>
						</li>
					{/each}
					<li>
						<button
							class="btn ghost pls-opt"
							type="button"
							aria-pressed={current === null}
							data-testid="plan-none"
							disabled={busy}
							onclick={() => choose(null)}>No planned printer</button
						>
					</li>
				</ul>
				{#if ctx.error}<p class="pls-err" role="alert">{ctx.error}</p>{/if}
			</div>
			<footer class="ds-modal__foot pls-foot">
				<button class="btn ghost" type="button" onclick={() => (open = false)}>Cancel</button>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.pls-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.pls-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.pls-x {
		border: 0;
		background: transparent;
		color: var(--muted);
		font-size: var(--fs-xl);
		line-height: 1;
		padding: var(--sp-2) var(--sp-5);
		cursor: pointer;
	}
	.pls-body {
		display: grid;
		gap: var(--sp-5);
	}
	.pls-lead,
	.pls-err {
		margin: 0;
	}
	.pls-lead {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pls-err {
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.pls-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.pls-list :global(.pls-opt) {
		width: 100%;
		justify-content: space-between;
		min-height: 44px;
		text-align: left;
	}
	.pls-list :global(.pls-opt[aria-pressed='true']) {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.pls-foot {
		display: flex;
		gap: var(--sp-4);
	}
</style>
