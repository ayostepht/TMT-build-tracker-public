<script lang="ts">
	import {
		MAX_DAY_LANES,
		blockAria,
		dayRows,
		inkOn,
		type DayPiece,
		type TlBlock,
		type TlLane
	} from './plan-timeline.ts';

	/**
	 * The phone timeline: one compact row per day, a thin lane per printer inside it, the 24 hours running
	 * left to right (06 / 12 / 18 marked, like the hours calendar). A print is a bar in its lane; one that
	 * crosses midnight carries on in the next day's row, a chevron marks the cut. Shows the next 7 days,
	 * then "Show N more days" or "Whole build". More than six printers: six lanes and a "+N" note that
	 * opens the list view. Blocks are buttons; the colour is the plate's main filament.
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
		onlist
	}: {
		lanes: TlLane[];
		from: number;
		to: number;
		now: number;
		tz: string;
		multi: boolean;
		onselect: (b: TlBlock) => void;
		onlist: () => void;
	} = $props();

	const STEP = 7;
	let shown = $state(STEP);
	let tw = $state(300);
	const rows = $derived(dayRows(lanes, from, to, tz, now));
	const hidden = $derived(Math.max(0, lanes.length - MAX_DAY_LANES));
	const n = $derived(Math.min(lanes.length, MAX_DAY_LANES));
	const lh = $derived(n <= 3 ? 18 : n === 4 ? 16 : 14);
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
</script>

<div class="ptl-agenda" style="--lh:{lh}px" data-testid="plan-tl-agenda">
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
						<span class="ptl-tag" title={l.name}>{l.tag}</span>
						<div class="ptl-atr">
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
										style="left:{p.a}%;width:{p.w}%;--hex:{b.hex ?? 'var(--plan-bar)'}"
										role="img"
										aria-label={blockAria(b, l.name, now, tz)}
									>
										{#if p.contFromPrev}<em class="ptl-chev ptl-chev-l" aria-hidden="true">‹</em
											>{/if}
										<span>{text(p)}</span>
										{#if p.contToNext}<em class="ptl-chev ptl-chev-r" aria-hidden="true">›</em>{/if}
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
										style="left:{p.a}%;width:{p.w}%;--hex:{b.hex ?? 'var(--plan-bar)'}"
										aria-label={blockAria(b, nameOf(b.printerId), now, tz)}
										data-testid="plan-tl-block"
										data-plate={b.plate}
										data-printer={b.printerId}
										data-kind={b.kind}
										onclick={() => onselect(b)}
									>
										{#if p.contFromPrev}<em class="ptl-chev ptl-chev-l" aria-hidden="true">‹</em
											>{/if}
										<span>{text(p)}</span>
										{#if p.contToNext}<em class="ptl-chev ptl-chev-r" aria-hidden="true">›</em>{/if}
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
				onclick={() => (shown = rows.length)}>Whole build</button
			>
		</div>
	{/if}
	{#if hidden > 0}
		<p class="ptl-hiddenp">
			<button type="button" class="ptl-linkbtn" data-testid="plan-tl-morelanes" onclick={onlist}
				>+{hidden} more {hidden === 1 ? 'printer' : 'printers'} in the list view</button
			>
		</p>
	{/if}
</div>

<style>
	.ptl-agenda {
		display: grid;
		gap: var(--sp-2);
		min-width: 0;
		--tagw: 26px;
	}
	.ptl-ahead,
	.ptl-al {
		display: grid;
		grid-template-columns: var(--tagw) minmax(0, 1fr);
		column-gap: var(--sp-1);
		align-items: center;
	}
	.ptl-ahead {
		padding: 0 var(--sp-3);
		height: 16px;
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
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		padding: var(--sp-2) var(--sp-3) var(--sp-3);
		min-width: 0;
	}
	.ptl-today {
		border-color: var(--ptl-now);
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
		font-style: normal;
		font-size: 14px;
		font-weight: 800;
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
	}
	.ptl-hiddenp {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.ptl-linkbtn {
		border: 0;
		background: none;
		padding: 0;
		font: inherit;
		color: var(--accent);
		text-decoration: underline;
		cursor: pointer;
	}
</style>
