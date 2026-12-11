<script lang="ts">
	import type { PlanRow } from '#lib/domain/planner.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import PlanAgenda from './PlanAgenda.svelte';
	import PlanBlockPop from './PlanBlockPop.svelte';
	import PlanGantt from './PlanGantt.svelte';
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
	 * The Plan view's main element: when each printer prints what. A Gantt chart from 1024 px (one row per
	 * printer, Day | Week | Whole build, scrolling sideways) and a day-by-day agenda on a phone. It draws the
	 * whole shared plan (other builds' prints in grey), and a block opens its details with the card actions.
	 * Test ids: `plan-timeline`, `plan-tl-zoom-day|week|build`, `plan-tl-list`.
	 */
	let {
		live,
		canAct,
		startable,
		pinnedHere,
		onstart,
		onpin,
		onmove,
		onlist
	}: {
		live: PlanLive;
		/** The viewer may start, pin and move this build's plates. */
		canAct: boolean;
		startable: (row: PlanRow) => boolean;
		pinnedHere: (row: PlanRow, printerId: string) => boolean;
		onstart: (row: PlanRow, printerId: string) => void;
		onpin: (row: PlanRow, printerId: string, on: boolean) => void;
		onmove: (row: PlanRow) => void;
		/** Open the printer list (the phone's "+N more printers"). */
		onlist: () => void;
	} = $props();
	const ctx = getBuildCtx();

	// Gantt from 1024 px, agenda below it.
	let wide = $state(false);
	$effect(() => {
		const mq = window.matchMedia('(min-width: 1024px)');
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
			onselect={(b) => (sel = b)}
		/>
	{:else}
		<PlanAgenda
			{lanes}
			from={range.from}
			to={range.to}
			{now}
			{tz}
			{multi}
			onselect={(b) => (sel = b)}
			{onlist}
		/>
	{/if}

	<p class="ptl-key" aria-hidden="true">
		<span><i class="ptl-k ptl-k-band"></i>someone can be there</span>
		<span><i class="ptl-k ptl-k-idle"></i>printer free, waiting for you</span>
		<span><i class="ptl-k ptl-k-out"></i>day out</span>
		<span>Colour is the plate's main filament</span>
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
	printerName={selLane?.name ?? ''}
	{now}
	{tz}
	canAct={canAct && ctx.view.build.kind === 'build'}
	canStart={!!sel?.row && startable(sel.row)}
	onstart={(r) => onstart(r, r.printerId)}
	onpin={(r, on) => onpin(r, r.printerId, on)}
	{onmove}
/>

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
