<script lang="ts">
	import {
		axisTicks,
		blockAria,
		blockLabel,
		inkOn,
		place,
		pxPerHour,
		xOf,
		type TlBlock,
		type TlLane,
		type Zoom
	} from './plan-timeline.ts';

	/**
	 * The desktop timeline: one row per printer, time along the x axis from now to the projected finish, in
	 * a horizontally scrolling box with the printer names pinned at the left. Bands show when someone can be
	 * at the printer, hatching the days marked out; the light amber wash is a printer that is free and
	 * waiting for someone. Blocks are buttons coloured by the plate's main filament. Plain CSS, no chart
	 * library. Test ids: `plan-tl-gantt`, `plan-tl-block`, `plan-tl-now`.
	 */
	let {
		lanes,
		from,
		to,
		zoom,
		now,
		tz,
		multi,
		onselect
	}: {
		lanes: TlLane[];
		from: number;
		to: number;
		zoom: Zoom;
		now: number;
		tz: string;
		multi: boolean;
		onselect: (b: TlBlock) => void;
	} = $props();

	const LABEL = 150;
	let vw = $state(0);
	const fit = $derived(Math.max(240, vw - LABEL));
	const pph = $derived(pxPerHour(zoom, from, to, fit));
	const trackW = $derived(Math.max(fit, ((to - from) / 3_600_000) * pph));
	/** A label is dropped when the next one is closer than its own width (the partial first day). */
	const ticks = $derived.by(() => {
		const all = axisTicks(from, to, zoom, tz, pph);
		return all.map((t, i) => {
			if (!t.label || !t.major) return t;
			const nxt = all.slice(i + 1).find((o) => o.label);
			const tooClose = nxt && xOf(nxt.at, from, pph) - xOf(t.at, from, pph) < 110;
			return tooClose ? { ...t, label: '' } : t;
		});
	});
	const px = (s: number, e: number) => {
		const a = place(Math.max(s, from), Math.min(e, to), from, pph);
		return `left:${a.left}px;width:${Math.max(0, a.width)}px`;
	};
	const widthOf = (b: TlBlock) => place(b.start, b.end, from, pph).width;
	const nowX = $derived(xOf(now, from, pph));
</script>

<div class="ptl-scroll" bind:clientWidth={vw} data-testid="plan-tl-gantt">
	<div class="ptl-canvas" style="width:{LABEL + trackW}px; --lab:{LABEL}px">
		<div class="ptl-head">
			<div class="ptl-corner"></div>
			<div class="ptl-axis" style="width:{trackW}px" aria-hidden="true">
				{#each ticks as t, i (i)}
					{#if t.label}
						<span
							class="ptl-tick"
							class:ptl-tick-major={t.major}
							style="left:{xOf(t.at, from, pph)}px{Math.abs(xOf(t.at, from, pph) - nowX) < 8
								? ';margin-left:42px'
								: ''}">{t.label}</span
						>
					{/if}
				{/each}
			</div>
		</div>
		{#each lanes as l (l.printerId)}
			<div class="ptl-lane" data-printer={l.printerId}>
				<div class="ptl-name" title={l.name}>{l.name}</div>
				<div class="ptl-track" style="width:{trackW}px">
					{#if l.always}<i class="ptl-always" aria-hidden="true"></i>{/if}
					{#each l.idle as [s, e] (s)}
						<i class="ptl-idle" style={px(s, e)} aria-hidden="true"></i>
					{/each}
					{#each l.attend as [s, e] (s)}
						{#if e > from && s < to}<i class="ptl-band" style={px(s, e)} aria-hidden="true"
							></i>{/if}
					{/each}
					{#each l.out as [s, e] (s)}<i class="ptl-out" style={px(s, e)} aria-hidden="true"
						></i>{/each}
					{#each ticks as t, i (i)}
						{#if t.major}<i
								class="ptl-line"
								style="left:{xOf(t.at, from, pph)}px"
								aria-hidden="true"
							></i>{/if}
					{/each}
					{#each l.blocks as b (b.id)}
						{@const w = widthOf(b)}
						{#if b.kind === 'run'}
							<div
								class="ptl-block ptl-run"
								class:ptl-ink-light={inkOn(b.hex) === 'light'}
								style="{px(b.start, b.end)}; --hex:{b.hex ?? 'var(--plan-bar)'}"
								role="img"
								aria-label={blockAria(b, l.name, now, tz)}
								title={blockAria(b, l.name, now, tz)}
								data-testid="plan-tl-run"
							>
								{#if b.progress != null}<i
										class="ptl-prog"
										style="width:{Math.min(100, Math.max(0, b.progress))}%"
									></i>{/if}
								<span class="ptl-text">{blockLabel(b, w)}</span>
							</div>
						{:else}
							<button
								type="button"
								class="ptl-block"
								class:ptl-other={b.kind === 'other'}
								class:ptl-mine={multi && b.kind === 'plan'}
								class:ptl-ink-light={b.kind === 'plan' && inkOn(b.hex) === 'light'}
								style="{px(b.start, b.end)}; --hex:{b.hex ?? 'var(--plan-bar)'}"
								aria-label={blockAria(b, l.name, now, tz)}
								title={blockAria(b, l.name, now, tz)}
								data-testid="plan-tl-block"
								data-plate={b.plate}
								data-printer={l.printerId}
								data-kind={b.kind}
								onclick={() => onselect(b)}
							>
								{#if b.pinned}<svg class="ptl-pin" viewBox="0 0 16 16" aria-hidden="true"
										><path
											d="M9.5 1.5 14.5 6.5l-1.6.7-2.3 2.3.2 3.2-1 1L6.6 10.4 3 14l-.9-.9 3.6-3.6L2.6 6.4l1-1 3.2.2 2.3-2.3z"
											fill="currentColor"
										/></svg
									>{/if}
								<span class="ptl-text">{blockLabel(b, w - (b.pinned ? 14 : 0))}</span>
							</button>
						{/if}
					{/each}
				</div>
			</div>
		{/each}
		{#if nowX >= 0 && nowX <= trackW}
			<i class="ptl-now" style="left:{LABEL + nowX}px" data-testid="plan-tl-now" aria-hidden="true"
				><b>Now</b></i
			>
		{/if}
	</div>
</div>

<style>
	.ptl-scroll {
		overflow-x: auto;
		overscroll-behavior-x: contain;
		border: 1px solid var(--line);
		border-radius: var(--r-xl);
		background: var(--card);
		max-width: 100%;
	}
	.ptl-canvas {
		position: relative;
		min-width: 100%;
	}
	.ptl-head,
	.ptl-lane {
		display: flex;
	}
	.ptl-corner,
	.ptl-name {
		position: sticky;
		left: 0;
		z-index: 4;
		flex: none;
		width: var(--lab);
		box-sizing: border-box;
		background: var(--card);
	}
	.ptl-name {
		display: flex;
		align-items: center;
		padding: 0 var(--sp-5) 0 var(--sp-6);
		font-family: var(--f-display);
		font-size: var(--fs-lg);
		font-weight: 600;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		border-right: 1px solid var(--line);
	}
	.ptl-axis {
		position: relative;
		flex: none;
		height: 30px;
		border-bottom: 1px solid var(--line);
	}
	.ptl-corner {
		border-bottom: 1px solid var(--line);
		border-right: 1px solid var(--line);
	}
	.ptl-tick {
		position: absolute;
		bottom: 5px;
		padding-left: 5px;
		font-size: var(--fs-xs);
		color: var(--muted);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.ptl-tick-major {
		color: var(--ink);
		font-weight: 600;
	}
	.ptl-lane + .ptl-lane .ptl-name,
	.ptl-lane + .ptl-lane .ptl-track {
		border-top: 1px solid var(--line);
	}
	.ptl-track {
		position: relative;
		flex: none;
		height: 64px;
		overflow: hidden;
		background: var(--paper);
	}
	.ptl-track > i {
		position: absolute;
		top: 0;
		bottom: 0;
	}
	.ptl-always {
		left: 0;
		right: 0;
		background: var(--plan-band);
		opacity: 0.35;
	}
	.ptl-band {
		background: var(--plan-band);
		border-left: 1px solid var(--plan-band-edge);
		border-right: 1px solid var(--plan-band-edge);
		box-sizing: border-box;
	}
	.ptl-idle {
		background: var(--ptl-idle);
	}
	.ptl-out {
		background: repeating-linear-gradient(
			135deg,
			var(--bad-soft),
			var(--bad-soft) 5px,
			transparent 5px,
			transparent 10px
		);
	}
	.ptl-line {
		width: 1px;
		background: var(--line);
	}
	.ptl-block {
		position: absolute;
		top: 11px;
		bottom: 11px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		padding: 0 6px;
		border: 0;
		border-radius: 7px;
		background: var(--hex);
		color: var(--ptl-on-light);
		box-shadow:
			inset 0 0 0 1px var(--ptl-edge),
			0 1px 2px rgb(0 0 0 / 0.14);
		font: inherit;
		font-size: var(--fs-xs);
		font-weight: 600;
		line-height: 1;
		text-align: left;
		overflow: hidden;
		cursor: pointer;
	}
	.ptl-ink-light {
		color: var(--ptl-on-dark);
	}
	.ptl-block:hover {
		filter: brightness(1.06);
		z-index: 2;
	}
	.ptl-block:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		z-index: 3;
	}
	.ptl-mine {
		box-shadow:
			inset 0 0 0 1px var(--ptl-edge),
			0 0 0 2px var(--accent);
	}
	.ptl-other {
		background: var(--ptl-other);
		color: var(--muted);
		box-shadow: inset 0 0 0 1px var(--ptl-other-edge);
		font-weight: 500;
	}
	.ptl-run {
		cursor: default;
		background-image: repeating-linear-gradient(
			135deg,
			rgb(255 255 255 / 0.22) 0 6px,
			transparent 6px 12px
		);
		background-color: var(--hex);
	}
	.ptl-prog {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		background: rgb(0 0 0 / 0.28);
	}
	.ptl-text {
		position: relative;
		min-width: 0;
		overflow: hidden;
		text-overflow: clip;
		white-space: nowrap;
	}
	.ptl-pin {
		flex: none;
		width: 12px;
		height: 12px;
	}
	.ptl-now {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 0;
		border-left: 2px solid var(--ptl-now);
		z-index: 5;
		pointer-events: none;
	}
	.ptl-now b {
		position: absolute;
		top: 2px;
		left: 3px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--ptl-now);
		color: var(--paper);
		font-size: 11px;
		font-weight: 700;
		line-height: 1.3;
	}
</style>
