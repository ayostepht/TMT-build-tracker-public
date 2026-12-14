<script lang="ts">
	import Icon from './Icon.svelte';
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import {
		MAX_DAY_LANES,
		blockAria,
		dayRows,
		inkOn,
		type DayPiece,
		type TlBlock,
		type TlLane
	} from './plan-timeline.ts';
	import type { MoveCheck } from '#lib/domain/plan-move.ts';
	import {
		currentPosition,
		dropEstimate,
		dropPosition,
		dropText,
		queueBlocks
	} from './plan-move-ui.ts';
	import { createBlockDrag, type DropTarget, type Held } from './plan-drag.svelte.ts';
	import PlanDragGhost from './PlanDragGhost.svelte';

	/**
	 * The phone timeline: one compact row per day, a thin lane per printer inside it, the 24 hours running
	 * left to right (06 / 12 / 18 marked, like the hours calendar). A print is a bar in its lane; one that
	 * crosses midnight carries on in the next day's row, a chevron marks the cut. Shows the next 7 days,
	 * then "Show N more days" or "Whole build". More than six printers: six lanes and a "+N" note that
	 * opens the list view. Blocks are buttons; the colour is the plate's main filament, a pin marks a plate that
	 * is held on its printer. Tapping a block opens its sheet (Print this next, Move to…, Swap with…, Unpin).
	 * Editors drag this build's blocks here too (the same pointer drag as the Gantt): drop on any printer's
	 * lane in any day, the time under the pointer picks the place in that printer's queue.
	 * Test ids: `plan-tl-agenda`, `plan-tl-day`, `plan-tl-block`, `plan-tl-more`, `plan-tl-all`,
	 * `plan-tl-morelanes`.
	 */
	let {
		lanes,
		from,
		to,
		now,
		tz,
		multi,
		onselect,
		onlist,
		canDrag = false,
		checkDrop,
		ondrop
	}: {
		lanes: TlLane[];
		from: number;
		to: number;
		now: number;
		tz: string;
		multi: boolean;
		onselect: (b: TlBlock) => void;
		onlist: () => void;
		/** The viewer may move this build's plates by dragging them. */
		canDrag?: boolean;
		checkDrop?: (b: TlBlock, printerId: string) => MoveCheck;
		ondrop?: (b: TlBlock, printerId: string, position: number, check: MoveCheck) => void;
	} = $props();

	const STEP = 7;
	let shown = $state(STEP);
	let tw = $state(300);
	const rows = $derived(dayRows(lanes, from, to, tz, now));
	const hidden = $derived(Math.max(0, lanes.length - MAX_DAY_LANES));
	const n = $derived(Math.min(lanes.length, MAX_DAY_LANES));
	let aw = $state(0);
	/** A window with room: taller lanes and the printers' full names. */
	const roomy = $derived(aw >= 560);
	const lh = $derived(roomy ? (n <= 4 ? 40 : 30) : n <= 3 ? 18 : n === 4 ? 16 : 14);
	const left = $derived(rows.length - shown);

	/** "14 · Headrest" when it fits, else the plate number, else nothing. */
	function text(p: DayPiece): string {
		const b = p.block;
		const px = (p.w / 100) * tw;
		if (b.kind === 'run') return px >= 56 ? 'Printing' : '';
		if (b.plate == null) return '';
		if (px >= 96 && b.name && b.name !== `Plate ${b.plate}`) return `${b.plate} · ${b.name}`;
		return px >= 18 ? String(b.plate) : '';
	}
	const nameOf = (id: string) => lanes.find((l) => l.printerId === id)?.name ?? '';

	// ---- drag and drop
	interface Over extends DropTarget {
		day: number;
	}
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- DOM nodes by day and printer, read only inside event handlers
	const tracks = new Map<
		string,
		{ el: HTMLElement; date: number; end: number; printerId: string }
	>();
	const track = (node: HTMLElement, p: { date: number; end: number; printerId: string }) => {
		const k = `${p.date}|${p.printerId}`;
		tracks.set(k, { el: node, ...p });
		return { destroy: () => tracks.delete(k) };
	};
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- per-drag memo, never rendered
	const cache = new Map<string, MoveCheck>();
	let cacheHeld: Held | null = null;
	function overAt(h: Held, cx: number, cy: number): Over | null {
		let best: {
			t: { el: HTMLElement; date: number; end: number; printerId: string };
			d: number;
		} | null = null;
		for (const t of tracks.values()) {
			const r = t.el.getBoundingClientRect();
			const d = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
			if (!best || d < best.d) best = { t, d };
		}
		if (!best || best.d > 10) return null;
		const t = best.t;
		const l = lanes.find((x) => x.printerId === t.printerId);
		if (!l) return null;
		const r = t.el.getBoundingClientRect();
		const f = Math.min(1, Math.max(0, (cx - r.left) / (r.width || 1)));
		const at = t.date + f * (t.end - t.date);
		const queue = queueBlocks(l, h.plate);
		const position = dropPosition(queue, at);
		if (cacheHeld !== h) {
			cache.clear();
			cacheHeld = h;
		}
		const key = `${h.plate}>${l.printerId}`;
		let check = cache.get(key);
		if (!check)
			cache.set(key, (check = checkDrop?.(h.b, l.printerId) ?? { ok: true, hard: [], soft: [] }));
		const start = dropEstimate(l, queue, position, now);
		return {
			printerId: l.printerId,
			position,
			check,
			day: t.date,
			noop: currentPosition(l, h.plate) === position,
			text: dropText({
				printerName: l.name,
				position,
				start,
				now,
				tz,
				hard: check.hard,
				soft: check.soft
			})
		};
	}
	const dnd = createBlockDrag<Over>({
		canDrag: () => canDrag,
		resolve: overAt,
		ondrop: (h, o) => ondrop?.(h.b, o.printerId, o.position, o.check)
	});
	const drag = $derived(dnd.drag);
	function click(b: TlBlock) {
		if (dnd.wasDrag) return;
		onselect(b);
	}
	$effect(() => dnd.destroy);
</script>

<div
	class="ptl-agenda"
	class:ptl-roomy={roomy}
	style="--lh:{lh}px"
	bind:clientWidth={aw}
	data-testid="plan-tl-agenda"
>
	<div class="ptl-ahead" aria-hidden="true">
		<span class="ptl-tagcol"></span>
		<div class="ptl-atrack" bind:clientWidth={tw}>
			{#each [6, 12, 18] as h (h)}
				<span style="left:{(h / 24) * 100}%">{String(h).padStart(2, '0')}</span>
			{/each}
		</div>
	</div>
	{#each rows.slice(0, shown) as d (d.date)}
		<section
			class="ptl-day"
			class:ptl-today={d.today}
			data-testid="plan-tl-day"
			aria-label={d.label}
		>
			<h4 class="ptl-day-h">{d.label}</h4>
			<div class="ptl-lanes">
				{#each d.lanes as l (l.printerId)}
					<div class="ptl-al" class:ptl-al-out={l.out}>
						<span class="ptl-tag" title={l.name}>{roomy ? l.name : l.tag}</span>
						<div
							class="ptl-atr"
							class:ptl-aover={drag?.over?.printerId === l.printerId &&
								drag.over.day === d.date &&
								drag.over.check.ok &&
								!drag.over.noop}
							class:ptl-aover-bad={drag?.over?.printerId === l.printerId &&
								drag.over.day === d.date &&
								!drag.over.check.ok}
							data-testid="plan-tl-alane"
							data-printer={l.printerId}
							use:track={{ date: d.date, end: d.end, printerId: l.printerId }}
						>
							{#each [25, 50, 75] as g (g)}<i class="ptl-ag" style="left:{g}%" aria-hidden="true"
								></i>{/each}
							{#if l.always}<i class="ptl-aalways" aria-hidden="true"></i>{/if}
							{#each l.idle as s, i (i)}
								<i class="ptl-aidle" style="left:{s.a}%;width:{s.w}%" aria-hidden="true"></i>
							{/each}
							{#each l.bands as s, i (i)}
								<i class="ptl-aband" style="left:{s.a}%;width:{s.w}%" aria-hidden="true"></i>
							{/each}
							{#each l.pieces as p (p.block.id)}
								{@const b = p.block}
								{#if b.kind === 'run'}
									<div
										class="ptl-ab ptl-ab-run"
										class:ptl-ink-light={inkOn(b.hex) === 'light'}
										class:ptl-cl={p.contFromPrev}
										class:ptl-cr={p.contToNext}
										style="left:{p.a}%;width:{p.w}%;--hex:{colorOrToken(b.hex, 'var(--plan-bar)')}"
										role="img"
										aria-label={blockAria(b, l.name, now, tz)}
									>
										{#if p.contFromPrev}<em class="ptl-chev ptl-chev-l" aria-hidden="true"
												><Icon name="chevron-left" size={14} /></em
											>{/if}
										<span>{text(p)}</span>
										{#if p.contToNext}<em class="ptl-chev ptl-chev-r" aria-hidden="true"
												><Icon name="chevron" size={14} /></em
											>{/if}
									</div>
								{:else}
									<button
										type="button"
										class="ptl-ab"
										class:ptl-ab-other={b.kind === 'other'}
										class:ptl-mine={multi && b.kind === 'plan'}
										class:ptl-ink-light={b.kind === 'plan' && inkOn(b.hex) === 'light'}
										class:ptl-cl={p.contFromPrev}
										class:ptl-cr={p.contToNext}
										class:ptl-adrag={canDrag && b.kind === 'plan'}
										class:ptl-adragging={drag?.b.id === b.id}
										style="left:{p.a}%;width:{p.w}%;--hex:{colorOrToken(b.hex, 'var(--plan-bar)')}"
										aria-label={blockAria(b, nameOf(b.printerId), now, tz)}
										title={b.kind === 'plan' && canDrag
											? `${blockAria(b, nameOf(b.printerId), now, tz)}. Drag to move it, or tap for more.`
											: undefined}
										draggable="false"
										ondragstart={(e) => e.preventDefault()}
										onpointerdown={(e) => dnd.down(e, b)}
										data-testid="plan-tl-block"
										data-plate={b.plate}
										data-printer={b.printerId}
										data-kind={b.kind}
										data-pinned={b.pinned || undefined}
										onclick={() => click(b)}
									>
										{#if b.pinned && (p.w / 100) * tw >= 18}<svg
												class="ptl-apin"
												viewBox="0 0 16 16"
												data-testid="plan-tl-pin"
												aria-hidden="true"
												><path
													d="M9.5 1.5 14.5 6.5l-1.6.7-2.3 2.3.2 3.2-1 1L6.6 10.4 3 14l-.9-.9 3.6-3.6L2.6 6.4l1-1 3.2.2 2.3-2.3z"
													fill="currentColor"
												/></svg
											>{/if}
										{#if p.contFromPrev}<em class="ptl-chev ptl-chev-l" aria-hidden="true"
												><Icon name="chevron-left" size={14} /></em
											>{/if}
										<span>{text(p)}</span>
										{#if p.contToNext}<em class="ptl-chev ptl-chev-r" aria-hidden="true"
												><Icon name="chevron" size={14} /></em
											>{/if}
									</button>
								{/if}
							{/each}
						</div>
					</div>
				{/each}
				{#if d.nowAt != null}
					<div class="ptl-anow" aria-hidden="true">
						<i style="left:{d.nowAt}%" data-testid="plan-tl-now"></i>
					</div>
				{/if}
			</div>
		</section>
	{/each}
	{#if left > 0}
		<div class="ptl-amore">
			<button
				type="button"
				class="btn sm ghost"
				data-testid="plan-tl-more"
				onclick={() => (shown += STEP)}>Show {Math.min(STEP, left)} more days</button
			>
			<button
				type="button"
				class="btn sm ghost"
				data-testid="plan-tl-all"
				onclick={() => (shown = rows.length)}>Show all days</button
			>
		</div>
	{/if}
	{#if drag}
		<PlanDragGhost {drag} />
	{/if}
	{#if hidden > 0}
		<p class="ptl-hiddenp">
			<button type="button" class="btn ghost sm" data-testid="plan-tl-morelanes" onclick={onlist}
				>+{hidden} more {hidden === 1 ? 'printer' : 'printers'} in the list view</button
			>
		</p>
	{/if}
</div>

<style>
	.ptl-apin {
		flex: none;
		width: 9px;
		height: 9px;
		margin-right: 1px;
	}
	/* One flush card; the days are hairline-separated rows, not a card each. */
	.ptl-agenda {
		display: grid;
		gap: 0;
		min-width: 0;
		--tagw: 26px;
		background: var(--card);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		overflow: clip;
	}
	.ptl-ahead,
	.ptl-al {
		display: grid;
		grid-template-columns: var(--tagw) minmax(0, 1fr);
		column-gap: var(--sp-1);
		align-items: center;
	}
	.ptl-ahead {
		padding: var(--sp-2) var(--sp-3) 0;
		height: 20px;
		box-sizing: content-box;
	}
	.ptl-atrack {
		position: relative;
		height: 100%;
		font-size: 11px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.ptl-atrack span {
		position: absolute;
		top: 0;
		transform: translateX(-50%);
	}
	.ptl-day {
		border-top: 1px solid var(--line);
		padding: var(--sp-3) var(--sp-3) var(--sp-3);
		min-width: 0;
	}
	.ptl-today {
		box-shadow: inset 3px 0 0 var(--ptl-now);
	}
	.ptl-day-h {
		margin: 0 0 var(--sp-1);
		font-family: var(--f-display);
		font-size: var(--fs-md);
		font-weight: 600;
		line-height: 1.2;
	}
	.ptl-lanes {
		position: relative;
		display: grid;
		gap: 2px;
	}
	.ptl-al {
		height: var(--lh);
	}
	.ptl-tag {
		font-size: 10px;
		font-weight: 700;
		color: var(--muted);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: clip;
	}
	.ptl-atr {
		position: relative;
		height: 100%;
		border-radius: 4px;
		overflow: hidden;
		background: color-mix(in srgb, var(--line) 45%, var(--paper));
	}
	.ptl-al-out .ptl-atr {
		background:
			repeating-linear-gradient(135deg, var(--bad) 0 1px, transparent 1px 6px), var(--bad-soft);
	}
	.ptl-ag {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 1px;
		background: var(--line);
	}
	.ptl-aalways,
	.ptl-aband,
	.ptl-aidle {
		position: absolute;
		top: 0;
		bottom: 0;
	}
	.ptl-aalways {
		left: 0;
		right: 0;
		background: var(--plan-band);
		opacity: 0.5;
	}
	.ptl-aband {
		background: var(--plan-band);
		box-shadow:
			inset 0 1px 0 var(--plan-band-edge),
			inset 0 -1px 0 var(--plan-band-edge);
		border-left: 2px solid var(--plan-band-edge);
		border-right: 2px solid var(--plan-band-edge);
		box-sizing: border-box;
	}
	.ptl-aidle {
		background: var(--ptl-idle);
	}
	.ptl-ab {
		position: absolute;
		top: 1px;
		bottom: 1px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		min-width: 3px;
		padding: 0 4px;
		border: 0;
		border-radius: 4px;
		background: var(--hex);
		color: var(--ptl-on-light);
		box-shadow: inset 0 0 0 1px var(--ptl-edge);
		font: inherit;
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
		overflow: visible;
		cursor: pointer;
	}
	.ptl-ab::after {
		content: '';
		position: absolute;
		inset: -3px 0;
	}
	.ptl-ab span {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.ptl-ink-light {
		color: var(--ptl-on-dark);
	}
	.ptl-ab:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
		z-index: 3;
	}
	.ptl-mine {
		box-shadow:
			inset 0 0 0 1px var(--ptl-edge),
			0 0 0 1.5px var(--accent);
	}
	.ptl-adrag {
		cursor: grab;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	}
	.ptl-adragging {
		opacity: 0.35;
		cursor: grabbing;
	}
	.ptl-aover {
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.ptl-aover-bad {
		box-shadow: inset 0 0 0 2px var(--bad);
	}
	.ptl-roomy {
		--tagw: 112px;
	}
	.ptl-roomy .ptl-tag {
		font-size: var(--fs-xs);
		padding-right: var(--sp-2);
		text-overflow: ellipsis;
	}
	.ptl-roomy .ptl-ab {
		font-size: var(--fs-xs);
	}
	.ptl-ab-other {
		background: var(--ptl-other);
		color: var(--muted);
		box-shadow: inset 0 0 0 1px var(--ptl-other-edge);
		font-weight: 500;
	}
	.ptl-ab-run {
		cursor: default;
		background-image: repeating-linear-gradient(
			135deg,
			rgb(255 255 255 / 0.22) 0 6px,
			transparent 6px 12px
		);
		background-color: var(--hex);
	}
	.ptl-cl {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
		padding-left: 10px;
	}
	.ptl-cr {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
		padding-right: 10px;
	}
	.ptl-chev {
		position: absolute;
		top: 50%;
		transform: translateY(-52%);
		display: inline-flex;
		line-height: 1;
	}
	.ptl-chev-l {
		left: 2px;
	}
	.ptl-chev-r {
		right: 2px;
	}
	.ptl-anow {
		position: absolute;
		top: 0;
		bottom: 0;
		left: calc(var(--tagw) + var(--sp-1));
		right: 0;
		pointer-events: none;
		z-index: 4;
	}
	.ptl-anow i {
		position: absolute;
		top: -2px;
		bottom: -2px;
		width: 0;
		border-left: 2px solid var(--ptl-now);
	}
	.ptl-amore {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2);
		padding: var(--sp-2) var(--sp-3);
		border-top: 1px solid var(--line);
	}
	.ptl-hiddenp {
		margin: 0;
		padding: var(--sp-3);
		border-top: 1px solid var(--line);
		font-size: var(--fs-sm);
	}
</style>
