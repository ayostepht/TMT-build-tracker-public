<script lang="ts">
	import Icon from './Icon.svelte';
	import InfoTip from './InfoTip.svelte';
	import { putScheduleOverride } from '#lib/client/api.ts';
	import type { PrinterPublic } from '#lib/printers/status.ts';
	import {
		dateIn,
		MAX_OVERRIDE_WINDOWS,
		type OverrideWindow
	} from '#lib/domain/schedule-windows.ts';
	import {
		MAX_WEEKS_AHEAD,
		blockSpan,
		blockText,
		buildDay,
		checkDayWindows,
		clampWeek,
		dayAria,
		daySummary,
		hasAnyHours,
		scaleFor,
		seedWindows,
		skippedLine,
		ticks,
		weekDates,
		weekLabel,
		type CalDay
	} from './plan-calendar.ts';

	/**
	 * "When can someone be at the printers?" as a week calendar: the printers' weekly hours merged, with
	 * days marked out or changed. One calendar for the whole workspace: saving a day changes it on every
	 * printer. Self-contained; the host passes the printers (from the printer store) and reloads them in
	 * `onsaved` (the store also reloads on the `config` printer event).
	 */
	let {
		printers,
		canEdit,
		now,
		viewerTz,
		hideTitle = false,
		onusual,
		onsaved
	}: {
		printers: PrinterPublic[];
		canEdit: boolean;
		/** Epoch ms; sets "today" and the first week. */
		now: number;
		/** The viewer's IANA zone (default: the browser's). */
		viewerTz?: string;
		/** The host already shows the title (a disclosure summary): keep it for screen readers only. */
		hideTitle?: boolean;
		/** "Set your usual hours": the host switches to its usual-hours editor. */
		onusual?: () => void;
		onsaved?: () => void;
	} = $props();

	const uid = $props.id();

	function browserZone(): string {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		} catch {
			return 'UTC';
		}
	}
	const tz = $derived(viewerTz || browserZone());

	const cal = $derived(
		printers.map((p) => ({ id: p.id, name: p.name, schedule: p.planner.schedule }))
	);
	const any = $derived(hasAnyHours(cal));

	let offset = $state(0);
	const today = $derived(dateIn(now, tz));
	const dates = $derived(weekDates(offset, now, tz));
	const days = $derived(dates.map((d) => buildDay(cal, d, tz, today)));
	const scale = $derived(scaleFor(days));
	const tickList = $derived(ticks(scale));

	// ---- swipe between weeks (phone) ----
	let sx = 0;
	let sy = 0;
	function ts(e: TouchEvent) {
		sx = e.touches[0].clientX;
		sy = e.touches[0].clientY;
	}
	function te(e: TouchEvent) {
		const dx = e.changedTouches[0].clientX - sx;
		const dy = e.changedTouches[0].clientY - sy;
		if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
		offset = clampWeek(offset + (dx < 0 ? 1 : -1));
	}

	// ---- the day editor ----
	let dlg = $state<HTMLDialogElement>();
	let open = $state(false);
	let trigger: HTMLElement | null = null;
	let editDay = $state<CalDay | null>(null);
	let out = $state(false);
	let blocks = $state<OverrideWindow[]>([]);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let note = $state<string | null>(null);

	function openDay(d: CalDay) {
		trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		editDay = d;
		out = d.out;
		blocks = d.out ? [] : seedWindows(cal, d.date);
		error = null;
		open = true;
	}
	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) dlg.showModal();
		else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	function addBlock() {
		if (blocks.length >= MAX_OVERRIDE_WINDOWS) return;
		blocks.push({ start: '18:00', end: '22:00' });
	}

	const checked = $derived(out ? { ok: true as const, windows: [] } : checkDayWindows(blocks));
	const hasOverride = $derived(!!editDay?.perPrinter.some((p) => p.state != null));

	async function save(windows: OverrideWindow[] | null) {
		if (!editDay || !printers.length) return;
		saving = true;
		error = null;
		try {
			const r = await putScheduleOverride(printers[0].id, {
				date: editDay.date,
				windows,
				tz,
				applyToAll: true
			});
			const skipped = skippedLine(r.skipped, cal);
			note = skipped || null;
			open = false;
			onsaved?.();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not save this day';
		} finally {
			saving = false;
		}
	}
	function saveDay() {
		if (!checked.ok) {
			error = checked.error;
			return;
		}
		void save(checked.windows);
	}
</script>

<section class="pcal" aria-labelledby="{uid}-t" data-testid="plan-calendar">
	<header class="pcal-head">
		<div class="pcal-titles">
			<h3 id="{uid}-t" class="pcal-title" class:pcal-sr={hideTitle}>Hours at the printers</h3>
			<InfoTip label="About the hours calendar">
				{#if canEdit}Everyone's usual hours. Tap a day to mark it out or change it.{:else}When
					someone can be at the printers.{/if}
			</InfoTip>
		</div>
		<div class="pcal-nav" role="group" aria-label="Week">
			<button
				type="button"
				class="btn ghost sm pcal-step"
				aria-label="Previous week"
				data-testid="pcal-prev"
				disabled={offset <= 0}
				onclick={() => (offset = clampWeek(offset - 1))}
				><Icon name="chevron-left" size={16} /></button
			>
			<span class="pcal-range" data-testid="pcal-range" aria-live="polite"
				>{weekLabel(dates[0])}</span
			>
			<button
				type="button"
				class="btn ghost sm pcal-step"
				aria-label="Next week"
				data-testid="pcal-next"
				disabled={offset >= MAX_WEEKS_AHEAD}
				onclick={() => (offset = clampWeek(offset + 1))}><Icon name="chevron" size={16} /></button
			>
		</div>
	</header>

	{#if !any}
		<p class="pcal-always-note" data-testid="pcal-empty">
			No hours set: the plan assumes someone is always there.
			{#if canEdit}
				{#if onusual}<button
						type="button"
						class="pcal-link"
						data-testid="pcal-setup"
						onclick={onusual}>Set your usual hours</button
					>
					or tap a day.{:else}Tap a day to change it.{/if}
			{/if}
		</p>
	{/if}
	<div class="pcal-board">
		<div class="pcal-axis" aria-hidden="true">
			{#each tickList as t, i (t.h)}
				<span
					class="pcal-tick"
					class:pcal-tick-first={i === 0}
					class:pcal-tick-last={i === tickList.length - 1}
					style="--at: {t.at}%">{String(t.h).padStart(2, '0')}</span
				>
			{/each}
		</div>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="pcal-days" ontouchstart={ts} ontouchend={te} data-testid="pcal-days">
			{#each days as d (d.date)}
				<button
					type="button"
					class="pcal-day"
					class:pcal-today={d.today}
					class:pcal-out={d.out}
					class:pcal-always={d.always}
					class:pcal-changed={d.changed && !d.out}
					disabled={d.past}
					aria-label={dayAria(d)}
					data-testid="pcal-day"
					data-date={d.date}
					onclick={() => openDay(d)}
				>
					<span class="pcal-dh">
						<b>{d.label.slice(0, 3)}</b>
						<span class="pcal-dn">{d.label.slice(4)}</span>
						{#if d.out}<span class="pcal-tag pcal-tag-out">Out</span>{:else if d.changed}<span
								class="pcal-tag pcal-tag-chg">Changed</span
							>{/if}
					</span>
					<span class="pcal-track" aria-hidden="true">
						{#each tickList as t (t.h)}<i class="pcal-grid" style="--at: {t.at}%"></i>{/each}
						{#each d.blocks as b (b.start)}
							{@const s = blockSpan(b, scale)}
							<span class="pcal-block" style="--a: {s.a}%; --w: {s.w}%">{blockText(b)}</span>
						{/each}
					</span>
					<span class="pcal-sum">
						{daySummary(d)}{#if d.differs}<span class="pcal-diff">differs by printer</span>{/if}
					</span>
				</button>
			{/each}
		</div>
	</div>
	<p class="pcal-legend">
		<span class="pcal-key pcal-key-on"></span> someone is there
		<span class="pcal-key pcal-key-chg"></span> changed
		<span class="pcal-key pcal-key-out"></span> out
	</p>

	{#if note}<p class="pcal-note" role="status" data-testid="pcal-note">{note}</p>{/if}
</section>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-dt"
	data-testid="pcal-sheet"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open && editDay}
		<div class="pcal-sh">
			<header class="ds-modal__head pcal-sh-head">
				<h2 id="{uid}-dt">{editDay.label}</h2>
				<button
					class="pcal-x ds-hit"
					type="button"
					aria-label="Cancel"
					onclick={() => (open = false)}><Icon name="close" size={22} /></button
				>
			</header>
			<div class="ds-modal__body pcal-sh-body">
				<p class="pcal-sh-lead">
					{#if editDay.out}Out this day.{:else if editDay.always}Always available: nobody's hours
						are set. Mark the day out, or add the hours someone is there.{:else if editDay.changed}Changed
						from the usual hours: {daySummary(editDay)}.{:else}Usual hours: {daySummary(
							editDay
						)}.{/if}
					{#if canEdit}Saving changes this day on every printer.{/if}
				</p>

				{#if editDay.differs}
					<ul class="pcal-per" data-testid="pcal-per-printer">
						{#each editDay.perPrinter as p (p.id)}
							<li>
								<b>{p.name}</b>:
								{#if !p.constrained}no hours set
								{:else if p.state === 'out'}out
								{:else if p.blocks.length}{p.blocks.map(blockText).join(', ')}{:else}no hours{/if}
							</li>
						{/each}
					</ul>
				{/if}

				{#if canEdit}
					<button
						type="button"
						class="btn pcal-outbtn"
						class:primary={out}
						aria-pressed={out}
						data-testid="pcal-out"
						onclick={() => {
							out = !out;
							if (!out && !blocks.length) {
								blocks = seedWindows(cal, editDay!.date, true);
								if (!blocks.length) blocks = [{ start: '18:00', end: '22:00' }];
							}
							error = null;
						}}>I'm out this day</button
					>

					{#if !out}
						<ul class="pcal-wins">
							{#each blocks as w, i (i)}
								<li class="pcal-win" data-testid="pcal-window">
									<label
										>From <input
											type="time"
											step="60"
											required
											data-testid="pcal-start"
											bind:value={w.start}
										/></label
									>
									<label
										>To <input
											type="time"
											step="60"
											required
											data-testid="pcal-end"
											bind:value={w.end}
										/></label
									>
									<button
										class="btn ghost sm"
										type="button"
										aria-label="Remove hours {i + 1}"
										data-testid="pcal-remove"
										onclick={() => blocks.splice(i, 1)}>Remove</button
									>
								</li>
							{/each}
						</ul>
						<button
							class="btn sm"
							type="button"
							data-testid="pcal-add"
							disabled={blocks.length >= MAX_OVERRIDE_WINDOWS}
							onclick={addBlock}>Add hours</button
						>
						<p class="pcal-hint">Hours that end earlier than they start run into the next day.</p>
					{/if}
				{/if}

				{#if error}<p class="pcal-bad" role="alert" data-testid="pcal-error">{error}</p>{/if}
			</div>
			<footer class="ds-modal__foot pcal-sh-foot">
				{#if canEdit}
					<button
						class="btn primary"
						type="button"
						data-testid="pcal-save"
						disabled={saving}
						onclick={saveDay}>{saving ? 'Saving…' : 'Save'}</button
					>
					{#if hasOverride}
						<button
							class="btn"
							type="button"
							data-testid="pcal-reset"
							disabled={saving}
							onclick={() => save(null)}>Reset to my usual hours</button
						>
					{/if}
				{/if}
				<button class="btn ghost" type="button" disabled={saving} onclick={() => (open = false)}
					>{canEdit ? 'Cancel' : 'Close'}</button
				>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.pcal {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
	}
	.pcal-head {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.pcal-title {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.pcal-sr {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.pcal-titles {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.pcal-nav {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.pcal-step {
		min-width: 44px;
		min-height: 44px;
		font-size: var(--fs-xl);
		line-height: 1;
	}
	.pcal-range {
		min-width: 9ch;
		text-align: center;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.pcal-always-note {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px dashed var(--plan-band-edge);
		border-radius: var(--r-md);
		background: var(--plan-band);
		font-size: var(--fs-sm);
	}
	.pcal-link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}
	.pcal-always .pcal-track {
		background: var(--plan-band);
		outline: 1px dashed var(--plan-band-edge);
		outline-offset: -1px;
	}

	/* phone: one row per day, hours run left to right */
	.pcal-board {
		display: grid;
		gap: var(--sp-2);
		min-width: 0;
	}
	.pcal-axis {
		position: relative;
		height: 1.2em;
		margin-left: calc(84px + var(--sp-4) * 2 + 1px);
		font-size: var(--fs-xs, 12px);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.pcal-tick {
		position: absolute;
		left: var(--at);
		transform: translateX(-50%);
	}
	.pcal-tick-first {
		transform: none;
	}
	.pcal-tick-last {
		transform: translateX(-100%);
	}
	.pcal-days {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--sp-2);
		min-width: 0;
		touch-action: pan-y;
	}
	.pcal-day {
		display: grid;
		grid-template-columns: 84px minmax(0, 1fr);
		grid-template-areas: 'head track' 'head sum';
		column-gap: var(--sp-4);
		align-items: center;
		min-width: 0;
		min-height: 56px;
		padding: var(--sp-3) var(--sp-4);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.pcal-day:disabled {
		cursor: default;
	}
	.pcal-day:disabled {
		opacity: 0.55;
	}
	.pcal-day:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.pcal-today {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.pcal-changed {
		border-color: var(--warn);
	}
	.pcal-out {
		background: var(--bad-soft);
	}
	.pcal-dh {
		grid-area: head;
		display: grid;
		justify-items: start;
		gap: 2px;
		line-height: 1.15;
	}
	.pcal-dn {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pcal-tag {
		padding: 0 var(--sp-3);
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		color: var(--ink);
	}
	.pcal-tag-chg {
		background: var(--warn-soft);
		border: 1px solid var(--warn);
	}
	.pcal-tag-out {
		background: var(--bad-soft);
		border: 1px solid var(--bad);
	}
	.pcal-track {
		grid-area: track;
		position: relative;
		height: 22px;
		border-radius: var(--r-sm, 4px);
		background: var(--accent-soft);
		overflow: hidden;
		min-width: 0;
	}
	.pcal-grid {
		position: absolute;
		top: 0;
		bottom: 0;
		left: var(--at);
		width: 1px;
		background: var(--line);
	}
	.pcal-block {
		position: absolute;
		top: 2px;
		bottom: 2px;
		left: var(--a);
		width: var(--w);
		box-sizing: border-box;
		border: 1px solid var(--plan-band-edge);
		border-radius: 4px;
		background: var(--plan-band);
		overflow: hidden;
		color: transparent;
		font-size: 0;
	}
	.pcal-changed .pcal-block {
		border-color: var(--warn);
	}
	.pcal-out .pcal-track {
		background: repeating-linear-gradient(
			135deg,
			var(--bad-soft),
			var(--bad-soft) 6px,
			var(--card) 6px,
			var(--card) 12px
		);
	}
	.pcal-sum {
		grid-area: sum;
		font-size: var(--fs-sm);
		color: var(--ink);
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.pcal-diff {
		display: block;
		color: var(--muted);
	}
	.pcal-legend {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-5);
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pcal-key {
		display: inline-block;
		width: 14px;
		height: 14px;
		margin-right: var(--sp-2);
		border: 1px solid var(--line);
		border-radius: 3px;
		vertical-align: -2px;
	}
	.pcal-key-on {
		background: var(--plan-band);
		border-color: var(--plan-band-edge);
	}
	.pcal-key-chg {
		background: var(--warn-soft);
		border-color: var(--warn);
	}
	.pcal-key-out {
		background: var(--bad-soft);
		border-color: var(--bad);
	}
	.pcal-note {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--warn);
		border-radius: var(--r-md);
		background: var(--warn-soft);
		font-size: var(--fs-sm);
	}

	/* desktop: seven columns, hours run top to bottom */
	@media (min-width: 900px) {
		.pcal-board {
			grid-template-columns: 44px minmax(0, 1fr);
			column-gap: var(--sp-3);
			align-items: start;
		}
		.pcal-axis {
			margin: 0;
			height: 380px;
			margin-top: 64px;
		}
		.pcal-tick {
			left: 0;
			right: 0;
			top: var(--at);
			text-align: right;
			transform: translateY(-50%);
		}
		.pcal-tick-first {
			transform: none;
		}
		.pcal-tick-last {
			transform: translateY(-100%);
		}
		.pcal-days {
			grid-template-columns: repeat(7, minmax(0, 1fr));
			gap: var(--sp-3);
		}
		.pcal-day {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: 'head' 'track' 'sum';
			row-gap: var(--sp-3);
			align-items: start;
			justify-items: stretch;
			padding: var(--sp-3);
		}
		.pcal-dh {
			height: 52px;
			align-content: start;
		}
		.pcal-track {
			height: 380px;
		}
		.pcal-grid {
			left: 0;
			right: 0;
			top: var(--at);
			bottom: auto;
			width: auto;
			height: 1px;
		}
		.pcal-block {
			left: 2px;
			right: 2px;
			top: var(--a);
			bottom: auto;
			width: auto;
			height: var(--w);
			padding: 2px 4px;
			color: var(--ink);
			font-size: 12px;
			font-variant-numeric: tabular-nums;
			line-height: 1.2;
		}
		.pcal-sum {
			min-height: 2.6em;
		}
	}

	/* the day sheet */
	.pcal-sh-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.pcal-sh-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.pcal-x {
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
	.pcal-sh-body {
		display: grid;
		gap: var(--sp-5);
		justify-items: start;
	}
	.pcal-sh-lead,
	.pcal-hint {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pcal-per {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		list-style: none;
		width: 100%;
		box-sizing: border-box;
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		font-size: var(--fs-sm);
		display: grid;
		gap: var(--sp-2);
	}
	.pcal-outbtn {
		min-height: 44px;
	}
	.pcal-wins {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-4);
		width: 100%;
	}
	.pcal-win {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--sp-4) var(--sp-5);
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
	}
	.pcal-win label {
		display: grid;
		gap: var(--sp-2);
		font-weight: 600;
		font-size: var(--fs-sm);
		min-width: 0;
	}
	.pcal-win input[type='time'] {
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
		min-height: 44px;
		box-sizing: border-box;
		max-width: 100%;
		min-width: 0;
	}
	.pcal-bad {
		margin: 0;
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.pcal-sh-foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
</style>
