<script lang="ts">
	import Icon from './Icon.svelte';
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import type { MoveFlow } from './plan-move-flow.svelte.ts';
	import PlanMovePick from './PlanMovePick.svelte';
	import PlanSwapList from './PlanSwapList.svelte';
	import type { TlBlock } from './plan-timeline.ts';
	import { durLabel, whenLabel } from './plan-view.ts';
	import { listLabels } from '#lib/domain/printer-prefs.ts';

	/**
	 * A timeline block's details in a small dialog (a bottom sheet on phones): plate, printer, how long, when
	 * it starts and is done, why it sits there (a pin, "moved by hand", the printer's preferences), and, for
	 * this build's own prints, the actions: Start…, Print this next, Move to… (printer and place), Swap with…
	 * (same color, similar time), Pin to this printer and Unpin. The same actions are on the phone; on desktop
	 * they are also the keyboard route to what drag and drop does. Another build's block is read-only.
	 * Test ids: `plan-tl-pop`, `plan-tl-pop-start`, `plan-tl-pop-next`, `plan-tl-pop-move`,
	 * `plan-tl-pop-swap`, `plan-tl-pop-pin`, `plan-tl-pop-unpin`, `plan-tl-pop-back`, `plan-pin-badge`,
	 * `plan-pref-note`.
	 */
	let {
		block = $bindable(null),
		view = $bindable('main'),
		live,
		flow,
		printerName,
		now,
		tz,
		canAct,
		canStart,
		onstart,
		onpin
	}: {
		block: TlBlock | null;
		/** What the dialog shows: the block's facts and actions, the move list or the swap list. */
		view?: 'main' | 'move' | 'swap';
		live: PlanLive;
		flow: MoveFlow;
		printerName: string;
		now: number;
		tz: string;
		canAct: boolean;
		canStart: boolean;
		onstart: (row: PlanRow) => void;
		onpin: (row: PlanRow) => void;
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
		view = 'main';
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}
	/** Close first: the follow-up dialog (Start, the confirm step) opens on top of nothing. */
	function act(fn: (row: PlanRow) => void) {
		const row = shown?.row;
		block = null;
		if (row) fn(row);
	}
	const b = $derived(shown);
	const row = $derived(b?.row);
	const own = $derived(!!b && b.kind === 'plan');
	const actions = $derived(own && canAct && !!row);
	/** Nothing queued before it on its printer: "Print this next" would change nothing. */
	const isNext = $derived.by(() => {
		if (!row) return false;
		const lane = live.full.lanes.find((l) => l.printerId === row.printerId);
		const first = lane?.rows.find((r) => !(r.plate === row.plate && !r.buildId));
		return !first || first.start >= row.start;
	});
	const swaps = $derived(view === 'swap' && row ? live.swapSuggestions({ plate: row.plate }) : []);
	const title = $derived(
		!b
			? ''
			: view === 'move'
				? `Move plate ${b.plate}`
				: view === 'swap'
					? `Swap plate ${b.plate}`
					: `${b.plate != null ? `Plate ${b.plate}` : 'Printing'}${
							b.name && b.name !== `Plate ${b.plate}` ? ` · ${b.name}` : ''
						}`
	);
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
			{#if view === 'main'}
				<span
					class="ptl-pop-chip"
					style:background={colorOrToken(b.hex, 'var(--ptl-other)')}
					aria-hidden="true"
				></span>
			{:else}
				<button
					class="btn sm ghost"
					type="button"
					data-testid="plan-tl-pop-back"
					onclick={() => (view = 'main')}>Back</button
				>
			{/if}
			<h2 id="{uid}-t">{title}</h2>
			<button
				class="ptl-pop-x ds-hit"
				type="button"
				aria-label="Close"
				onclick={() => (block = null)}><Icon name="close" size={22} /></button
			>
		</header>
		<div class="ds-modal__body ptl-pop-body">
			{#if view === 'move' && row}
				<PlanMovePick
					{live}
					{row}
					onpick={(printerId, position) => act((r) => void flow.move(r.plate, printerId, position))}
				/>
			{:else if view === 'swap' && row}
				<p class="ptl-pop-why">
					Plates with the same main filament color and about the same time, closest first. Each
					takes the other's printer and place, so the filament that is loaded stays.
				</p>
				<PlanSwapList
					suggestions={swaps}
					{now}
					{tz}
					onpick={(s) => act((r) => void flow.swap(r.plate, s))}
				/>
			{:else}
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
						<dd data-testid="plan-pin-badge">
							{b.manual ? 'Moved by hand: it keeps this place' : 'Held on this printer'}
						</dd>
					{/if}
					{#if b.prefer.length}
						<dt>Preferred</dt>
						<dd data-testid="plan-pref-note">
							{printerName} is preferred for {listLabels(b.prefer)}
						</dd>
					{:else if row?.preferredElsewhere}
						<dt>Preferred</dt>
						<dd data-testid="plan-pref-note">
							{row.preferredElsewhere.name} prefers {listLabels(row.preferredElsewhere.labels)}, but
							it could not start before {whenLabel(row.preferredElsewhere.at, now, tz)}
						</dd>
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
			{/if}
		</div>
		<footer class="ds-modal__foot ptl-pop-foot">
			{#if view === 'main'}
				{#if actions && row}
					{#if canStart}
						<button
							class="btn go"
							type="button"
							data-testid="plan-tl-pop-start"
							onclick={() => act(onstart)}
							>Start… <span class="btn-arrow" aria-hidden="true">→</span></button
						>
					{/if}
					{#if !isNext}
						<button
							class="btn sm"
							type="button"
							data-testid="plan-tl-pop-next"
							onclick={() => act((r) => void flow.next(r.plate, r.printerId))}
							>Print this next</button
						>
					{/if}
					<button
						class="btn sm"
						type="button"
						data-testid="plan-tl-pop-move"
						onclick={() => (view = 'move')}>Move to…</button
					>
					<button
						class="btn sm"
						type="button"
						data-testid="plan-tl-pop-swap"
						onclick={() => (view = 'swap')}>Swap with…</button
					>
					{#if b.pinned}
						<button
							class="btn sm ghost"
							type="button"
							data-testid="plan-tl-pop-unpin"
							onclick={() => act((r) => void flow.unpin(r.plate))}>Unpin</button
						>
					{:else}
						<button
							class="btn sm ghost"
							type="button"
							data-testid="plan-tl-pop-pin"
							onclick={() => act(onpin)}>Pin to this printer</button
						>
					{/if}
				{/if}
				<button class="btn ghost" type="button" onclick={() => (block = null)}>Close</button>
			{:else}
				<button class="btn ghost" type="button" onclick={() => (block = null)}>Cancel</button>
			{/if}
		</footer>
	{/if}
</dialog>

<style>
	.ptl-pop {
		width: min(460px, calc(100vw - 32px));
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
