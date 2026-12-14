<script lang="ts">
	import type { PlanRow } from '#lib/domain/planner.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import PlanAgenda from './PlanAgenda.svelte';
	import PlanBlockPop from './PlanBlockPop.svelte';
	import PlanGantt from './PlanGantt.svelte';
	import PlanMoveConfirm from './PlanMoveConfirm.svelte';
	import { createMoveFlow } from './plan-move-flow.svelte.ts';
	import {
		ZOOMS,
		blockAria,
		buildTimeline,
		defaultZoom,
		timelineRange,
		type TlBlock,
		type Zoom
	} from './plan-timeline.ts';

	/**
	 * The Plan view's main element: when each printer prints what. A Gantt chart on a desktop or laptop window (one row per
	 * printer, Day | Week | Whole build, scrolling sideways) and a day-by-day agenda on a phone. It draws the
	 * whole shared plan (other builds' prints in grey), and a block opens its details with the card actions.
	 * Editors can move this build's plates: drag a block to another printer or place on the Gantt, or open it
	 * and use Print this next, Move to…, Swap with… and Unpin (the phone's route). A moved plate is pinned and
	 * the rest of the plan flows around it; `createMoveFlow` asks for a yes when the move needs one.
	 * Test ids: `plan-timeline`, `plan-tl-zoom-day|week|build`, `plan-tl-list`, `plan-move-notice`.
	 */
	let {
		live,
		canAct,
		startable,
		pinnedHere,
		onstart,
		onpin,
		onlist
	}: {
		live: PlanLive;
		/** The viewer may start, pin and move this build's plates. */
		canAct: boolean;
		startable: (row: PlanRow) => boolean;
		pinnedHere: (row: PlanRow, printerId: string) => boolean;
		onstart: (row: PlanRow, printerId: string) => void;
		onpin: (row: PlanRow, printerId: string, on: boolean) => void;
		/** Open the printer list (the phone's "+N more printers"). */
		onlist: () => void;
	} = $props();
	const ctx = getBuildCtx();
	// `live` is created once by the Plan view and never swapped.
	// svelte-ignore state_referenced_locally
	const flow = createMoveFlow(live);
	/** The viewer may move this build's plates (the server checks too). */
	const canMove = $derived(canAct && ctx.view.build.kind === 'build');

	// Gantt on a laptop or desktop window (a mouse from 720 px, anything from 1024 px); the day-by-day cards on
	// a phone and a narrow touch window. Both layouts drag.
	let wide = $state(false);
	$effect(() => {
		const mq = window.matchMedia('(min-width: 1024px), (min-width: 720px) and (pointer: fine)');
		wide = mq.matches;
		const on = () => (wide = mq.matches);
		mq.addEventListener('change', on);
		return () => mq.removeEventListener('change', on);
	});

	const now = $derived(live.tick);
	const tz = $derived(live.tz);
	const lanes = $derived(
		buildTimeline({
			lanes: live.full.lanes,
			printers: live.cards.map((c) => c.pl),
			schedules: Object.fromEntries(
				live.cards.map((c) => [c.lane.printerId, c.pub.planner.schedule])
			),
			running: Object.fromEntries(
				live.cards
					.filter((c) => c.pl.busyUntil != null)
					.map((c) => {
						const job = live.jobs.find((j) => j.printerId === c.lane.printerId);
						const pr = c.pub.status?.progress;
						return [
							c.lane.printerId,
							{ plate: job?.plate ?? null, progress: typeof pr === 'number' ? pr : null }
						];
					})
			),
			view: ctx.view,
			pinned: (r) => pinnedHere(r, r.printerId),
			now,
			tz
		})
	);
	const range = $derived(timelineRange(now, lanes, tz));
	const multi = $derived(lanes.some((l) => l.blocks.some((b) => b.kind === 'other')));
	const hasBlocks = $derived(lanes.some((l) => l.blocks.length));

	let picked = $state<Zoom | null>(null);
	const zoom = $derived(picked ?? defaultZoom(range.from, range.to));

	let sel = $state<TlBlock | null>(null);
	let popView = $state<'main' | 'move' | 'swap'>('main');
	/** Open a plan row's popover, on a view (the list view's "Move…" button). */
	export function openFor(row: PlanRow, view: 'main' | 'move' | 'swap' = 'main') {
		const b = lanes.flatMap((l) => l.blocks).find((x) => x.kind === 'plan' && x.row === row);
		const hit =
			b ??
			lanes
				.flatMap((l) => l.blocks)
				.find((x) => x.kind === 'plan' && x.plate === row.plate && x.printerId === row.printerId);
		if (!hit) return;
		popView = view;
		sel = hit;
	}
	const selLane = $derived(lanes.find((l) => l.printerId === sel?.printerId));
	const sorted = $derived(
		lanes
			.flatMap((l) => l.blocks.map((b) => ({ b, name: l.name })))
			.sort((x, y) => x.b.start - y.b.start)
	);
</script>

<section class="ptl" data-testid="plan-timeline" aria-labelledby="ptl-t">
	<header class="ptl-bar">
		<h3 id="ptl-t">Timeline</h3>
		{#if wide}
			<div class="ptl-zoom" role="group" aria-label="Zoom">
				{#each ZOOMS as z (z.id)}
					<button
						type="button"
						class="ptl-z"
						aria-pressed={zoom === z.id}
						data-testid="plan-tl-zoom-{z.id}"
						onclick={() => (picked = z.id)}>{z.label}</button
					>
				{/each}
			</div>
		{/if}
	</header>

	{#if flow.notice}
		<p
			class="ptl-notice"
			class:ptl-notice-bad={flow.notice.tone === 'bad'}
			role={flow.notice.tone === 'bad' ? 'alert' : 'status'}
			data-testid="plan-move-notice"
		>
			<span>{flow.notice.text}</span>
			<button class="btn sm ghost" type="button" onclick={() => flow.dismiss()}>Dismiss</button>
		</p>
	{/if}

	{#if !hasBlocks}
		<p class="ptl-empty" data-testid="plan-tl-empty">Nothing to show on a timeline yet.</p>
	{:else if wide}
		<PlanGantt
			{lanes}
			from={range.from}
			to={range.to}
			{zoom}
			{now}
			{tz}
			{multi}
			onselect={(b) => {
				popView = 'main';
				sel = b;
			}}
			canDrag={canMove}
			checkDrop={(b, printerId) => live.checkMove({ plate: b.plate ?? 0 }, printerId)}
			ondrop={(b, printerId, position, check) =>
				void flow.move(b.plate ?? 0, printerId, position, check)}
		/>
	{:else}
		<PlanAgenda
			{lanes}
			from={range.from}
			to={range.to}
			{now}
			{tz}
			{multi}
			onselect={(b) => {
				popView = 'main';
				sel = b;
			}}
			{onlist}
			canDrag={canMove}
			checkDrop={(b, printerId) => live.checkMove({ plate: b.plate ?? 0 }, printerId)}
			ondrop={(b, printerId, position, check) =>
				void flow.move(b.plate ?? 0, printerId, position, check)}
		/>
	{/if}

	<p class="ptl-key" aria-hidden="true">
		<span><i class="ptl-k ptl-k-band"></i>someone can be there</span>
		<span><i class="ptl-k ptl-k-idle"></i>printer free, waiting for you</span>
		<span><i class="ptl-k ptl-k-out"></i>day out</span>
		<span>Colour is the plate's main filament</span>
		{#if canMove}<span>Drag one of this build's blocks to move it, or open it for more</span>{/if}
		{#if multi}<span><i class="ptl-k ptl-k-other"></i>another build</span>{/if}
	</p>

	<ul class="ptl-sr" data-testid="plan-tl-list" aria-label="Timeline as a list">
		{#each sorted as { b, name } (b.id)}
			<li>{blockAria(b, name, now, tz)}</li>
		{/each}
	</ul>
</section>

<PlanBlockPop
	bind:block={sel}
	bind:view={popView}
	{live}
	{flow}
	printerName={selLane?.name ?? ''}
	{now}
	{tz}
	canAct={canMove}
	canStart={!!sel?.row && startable(sel.row)}
	onstart={(r) => onstart(r, r.printerId)}
	onpin={(r) => onpin(r, r.printerId, true)}
/>
<PlanMoveConfirm {flow} />

<style>
	.ptl {
		display: grid;
		gap: var(--sp-4);
		min-width: 0;
	}
	.ptl-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.ptl-bar h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.ptl-zoom {
		display: flex;
		gap: var(--sp-2);
		padding: var(--sp-2);
		border-radius: var(--r-md);
		background: var(--accent-soft);
	}
	.ptl-z {
		min-height: 36px;
		padding: 0 var(--sp-5);
		border: 0;
		border-radius: var(--r-sm);
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		white-space: nowrap;
		cursor: pointer;
	}
	.ptl-z[aria-pressed='true'] {
		background: var(--card);
		color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.ptl-z:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.ptl-empty {
		margin: 0;
		color: var(--muted);
	}
	.ptl-notice {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
		margin: 0;
		padding: var(--sp-4) var(--sp-6);
		border: 1px solid var(--line);
		border-left: 4px solid var(--ok);
		border-radius: var(--r-md);
		background: var(--card);
		font-size: var(--fs-sm);
	}
	.ptl-notice-bad {
		border-left-color: var(--bad);
	}
	.ptl-key {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2) var(--sp-6);
		margin: 0;
		font-size: var(--fs-xs);
		color: var(--muted);
	}
	.ptl-key span {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.ptl-k {
		display: inline-block;
		width: 14px;
		height: 10px;
		border: 1px solid var(--line);
		border-radius: 2px;
	}
	.ptl-k-band {
		background: var(--plan-band);
		border-color: var(--plan-band-edge);
	}
	.ptl-k-idle {
		background: var(--ptl-idle);
	}
	.ptl-k-out {
		background: repeating-linear-gradient(
			135deg,
			var(--bad-soft),
			var(--bad-soft) 3px,
			transparent 3px,
			transparent 6px
		);
	}
	.ptl-k-other {
		background: var(--ptl-other);
		border-color: var(--ptl-other-edge);
	}
	.ptl-sr {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
		list-style: none;
	}
</style>
