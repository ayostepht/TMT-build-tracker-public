<script lang="ts">
	import type { PlanRow } from '#lib/domain/planner.ts';
	import type { TlBlock } from './plan-timeline.ts';
	import { durLabel, whenLabel } from './plan-view.ts';

	/**
	 * A timeline block's details in a small dialog (a bottom sheet on phones): plate, printer, how long, when
	 * it starts and is done, why it sits there, and, for this build's own prints, the same actions as the
	 * printer cards (Start…, Pin to this printer, Move to…). Another build's block is read-only. Test ids:
	 * `plan-tl-pop`, `plan-tl-pop-start`, `plan-tl-pop-pin`, `plan-tl-pop-move`.
	 */
	let {
		block = $bindable(null),
		printerName,
		now,
		tz,
		canAct,
		canStart,
		onstart,
		onpin,
		onmove
	}: {
		block: TlBlock | null;
		printerName: string;
		now: number;
		tz: string;
		canAct: boolean;
		canStart: boolean;
		onstart: (row: PlanRow) => void;
		onpin: (row: PlanRow, on: boolean) => void;
		onmove: (row: PlanRow) => void;
	} = $props();

	const uid = $props.id();
	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;
	let shown = $state<TlBlock | null>(null);

	$effect(() => {
		if (!dlg) return;
		if (block && !dlg.open) {
			shown = block;
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!block && dlg.open) dlg.close();
	});
	function onclose() {
		block = null;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}
	/** Close first: the follow-up dialog (Start, Move) opens on top of nothing. */
	function act(fn: (row: PlanRow) => void) {
		const row = shown?.row;
		block = null;
		if (row) fn(row);
	}
	const b = $derived(shown);
	const row = $derived(b?.row);
	const own = $derived(!!b && b.kind === 'plan');
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet ptl-pop"
	aria-labelledby="{uid}-t"
	data-testid="plan-tl-pop"
	{onclose}
	onclick={(e) => e.target === dlg && (block = null)}
>
	{#if b && block}
		<header class="ds-modal__head ptl-pop-head">
			<span class="ptl-pop-chip" style:background={b.hex ?? 'var(--ptl-other)'} aria-hidden="true"
			></span>
			<h2 id="{uid}-t">
				{b.plate != null ? `Plate ${b.plate}` : 'Printing'}{b.name && b.name !== `Plate ${b.plate}`
					? ` · ${b.name}`
					: ''}
			</h2>
			<button class="ptl-pop-x" type="button" aria-label="Close" onclick={() => (block = null)}
				>×</button
			>
		</header>
		<div class="ds-modal__body ptl-pop-body">
			<dl class="ptl-pop-facts">
				<dt>Printer</dt>
				<dd>{printerName}</dd>
				{#if b.kind === 'run'}
					<dt>Status</dt>
					<dd>
						Printing now{b.progress != null ? `, ${Math.round(b.progress)}%` : ''}, done {whenLabel(
							b.end,
							now,
							tz
						)}
					</dd>
				{:else}
					<dt>Duration</dt>
					<dd>{durLabel(b.end - b.start)}{row?.approx ? ' (about)' : ''}</dd>
					<dt>Starts</dt>
					<dd>{b.start <= now + 60_000 ? 'now' : whenLabel(b.start, now, tz)}</dd>
					<dt>Done</dt>
					<dd>{whenLabel(b.end, now, tz)}</dd>
				{/if}
				{#if b.pinned}
					<dt>Pinned</dt>
					<dd>Held on this printer</dd>
				{/if}
			</dl>
			{#if b.kind === 'other'}
				<p class="ptl-pop-why" data-testid="plan-tl-pop-other">
					Planned for <strong>{b.buildName ?? 'another build'}</strong>. Open that build to change
					its plan.
				</p>
			{:else if row?.reason}
				<p class="ptl-pop-why">{row.reason}</p>
			{/if}
		</div>
		<footer class="ds-modal__foot ptl-pop-foot">
			{#if own && canAct && row}
				{#if canStart}
					<button
						class="btn go"
						type="button"
						data-testid="plan-tl-pop-start"
						onclick={() => act(onstart)}
						>Start… <span class="btn-arrow" aria-hidden="true">→</span></button
					>
				{/if}
				<button
					class="btn sm ghost"
					type="button"
					data-testid="plan-tl-pop-pin"
					aria-pressed={b.pinned}
					onclick={() => act((r) => onpin(r, !b.pinned))}
					>{b.pinned ? 'Pinned here · Unpin' : 'Pin to this printer'}</button
				>
				<button
					class="btn sm ghost"
					type="button"
					data-testid="plan-tl-pop-move"
					onclick={() => act(onmove)}>Move to…</button
				>
			{/if}
			<button class="btn ghost" type="button" onclick={() => (block = null)}>Close</button>
		</footer>
	{/if}
</dialog>

<style>
	.ptl-pop {
		width: min(420px, calc(100vw - 32px));
	}
	@media (max-width: 760px) {
		.ptl-pop {
			width: 100%;
		}
	}
	.ptl-pop-head {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
	}
	.ptl-pop-head h2 {
		margin: 0;
		flex: 1;
		min-width: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
		overflow-wrap: anywhere;
	}
	.ptl-pop-chip {
		flex: none;
		width: 18px;
		height: 18px;
		border-radius: 5px;
		box-shadow: inset 0 0 0 1px var(--ptl-edge);
	}
	.ptl-pop-x {
		border: 0;
		background: transparent;
		color: var(--muted);
		font-size: var(--fs-xl);
		line-height: 1;
		padding: var(--sp-2) var(--sp-5);
		cursor: pointer;
	}
	.ptl-pop-body {
		display: grid;
		gap: var(--sp-5);
	}
	.ptl-pop-facts {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: var(--sp-2) var(--sp-6);
		margin: 0;
		font-size: var(--fs-sm);
	}
	.ptl-pop-facts dt {
		color: var(--muted);
	}
	.ptl-pop-facts dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}
	.ptl-pop-why {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.ptl-pop-foot {
		justify-content: flex-start;
	}
</style>
