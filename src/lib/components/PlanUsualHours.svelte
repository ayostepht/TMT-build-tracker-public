<script lang="ts">
	import { putPrinterSchedule } from '#lib/client/api.ts';
	import { DAY_ORDER, DAY_SHORT } from '#lib/domain/schedule-summary.ts';
	import {
		MAX_WINDOWS,
		validateSchedule,
		type PrinterSchedule,
		type ScheduleWindow
	} from '#lib/domain/schedule-windows.ts';
	import type { PrinterPublic } from '#lib/printers/status.ts';
	import { SUGGESTED_WINDOWS, usualDiffers, usualSource } from './plan-calendar.ts';

	/**
	 * "Usual hours": the weekly windows for the whole workspace. Saving sets the same windows and zone on
	 * every printer and leaves each printer's slots, TPU, changeover and date overrides as they were (the
	 * whole-schedule PUT keeps overrides when the body has none). Starts from the first printer that has
	 * weekly hours, or a suggestion that is only saved when someone presses Save.
	 */
	let {
		printers,
		viewerTz,
		onsaved
	}: {
		printers: PrinterPublic[];
		viewerTz: string;
		onsaved?: () => void;
	} = $props();

	const cal = $derived(
		printers.map((p) => ({ id: p.id, name: p.name, schedule: p.planner.schedule }))
	);
	const differs = $derived(usualDiffers(cal));

	function start() {
		const src = usualSource(cal);
		return {
			windows: (src?.windows ?? SUGGESTED_WINDOWS).map((w) => ({ ...w, days: [...w.days] })),
			tz: src?.tz ?? viewerTz,
			suggested: !src
		};
	}
	// Read once: the form is the user's own until they save (a reload of the store must not wipe typing).
	const init = start();
	let windows = $state<ScheduleWindow[]>(init.windows);
	let tz = $state(init.tz);
	const suggested = init.suggested;
	let saving = $state(false);
	let error = $state<string | null>(null);
	let saved = $state(false);

	function toggleDay(w: ScheduleWindow, d: number) {
		w.days = w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d];
	}
	function addWindow() {
		if (windows.length < MAX_WINDOWS)
			windows.push({ days: [1, 2, 3, 4, 5], start: '17:00', end: '22:00' });
	}

	/** The schedule to write for one printer: the new windows and zone, its other settings kept. */
	function scheduleFor(p: PrinterPublic): PrinterSchedule | string {
		const base = p.planner.schedule;
		const r = validateSchedule({
			tz: tz.trim(),
			windows,
			slots: base ? base.slots : p.planner.defaults.slots,
			tpu: base ? base.tpu : (p.planner.defaults.tpuDefault ?? false),
			changeoverMin: base?.changeoverMin
		});
		return r.ok ? r.schedule : r.error;
	}

	async function save() {
		error = null;
		saved = false;
		const built = printers.map((p) => ({ p, s: scheduleFor(p) }));
		const bad = built.find((b) => typeof b.s === 'string');
		if (bad) {
			error = bad.s as string;
			return;
		}
		saving = true;
		try {
			for (const b of built) await putPrinterSchedule(b.p.id, b.s as PrinterSchedule);
			saved = true;
			onsaved?.();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not save the usual hours';
			onsaved?.();
		} finally {
			saving = false;
		}
	}
</script>

<section class="puh" data-testid="plan-usual" aria-label="Usual hours">
	<p class="puh-lead">
		The weekly hours someone can be at the printers. They apply to all {printers.length === 1
			? 'printers'
			: `${printers.length} printers`}; days you mark out stay as they are.
		{#if suggested}Suggested hours, nothing is saved until you press Save.{/if}
	</p>
	{#if differs}
		<p class="puh-warn" role="status" data-testid="usual-differs">
			Printers have different usual hours; saving sets the same hours on all of them.
		</p>
	{/if}

	<ul class="puh-wins">
		{#each windows as w, i (i)}
			<li class="puh-win" data-testid="usual-window">
				<div class="puh-days" role="group" aria-label="Days of hours {i + 1}">
					{#each DAY_ORDER as d (d)}
						<button
							type="button"
							class="puh-chip"
							class:on={w.days.includes(d)}
							aria-pressed={w.days.includes(d)}
							data-testid="usual-day-{d}"
							onclick={() => toggleDay(w, d)}>{DAY_SHORT[d]}</button
						>
					{/each}
				</div>
				<div class="puh-times">
					<label
						>From <input
							type="time"
							step="60"
							required
							data-testid="usual-start"
							bind:value={w.start}
						/></label
					>
					<label
						>To <input
							type="time"
							step="60"
							required
							data-testid="usual-end"
							bind:value={w.end}
						/></label
					>
					<button
						class="btn ghost sm"
						type="button"
						aria-label="Remove hours {i + 1}"
						data-testid="usual-remove"
						onclick={() => windows.splice(i, 1)}>Remove</button
					>
				</div>
			</li>
		{/each}
	</ul>
	<div class="puh-row">
		<button
			class="btn sm"
			type="button"
			data-testid="usual-add"
			disabled={windows.length >= MAX_WINDOWS}
			onclick={addWindow}>Add hours</button
		>
		<p class="puh-hint">Hours that end earlier than they start run into the next day.</p>
	</div>
	<label class="puh-f"
		>Time zone
		<input
			type="text"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			data-testid="usual-tz"
			bind:value={tz}
		/>
	</label>

	{#if error}<p class="puh-bad" role="alert" data-testid="usual-error">{error}</p>{/if}
	{#if saved}<p class="puh-ok" role="status" data-testid="usual-saved">
			Saved for all printers.
		</p>{/if}
	<div class="puh-foot">
		<button
			class="btn primary"
			type="button"
			data-testid="usual-save"
			disabled={saving || !printers.length}
			onclick={save}>{saving ? 'Saving…' : 'Save for all printers'}</button
		>
	</div>
</section>

<style>
	.puh {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
		justify-items: start;
	}
	.puh-lead,
	.puh-hint {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.puh-warn {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--warn);
		border-radius: var(--r-md);
		background: var(--warn-soft);
		font-size: var(--fs-sm);
	}
	.puh-wins {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-5);
		width: 100%;
	}
	.puh-win {
		display: grid;
		gap: var(--sp-4);
		padding: var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		min-width: 0;
	}
	.puh-days {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2);
	}
	.puh-chip {
		flex: 1 1 0;
		min-width: 40px;
		min-height: 44px;
		padding: 0 var(--sp-2);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.puh-chip.on {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--on-fill);
	}
	.puh-times {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--sp-5);
	}
	.puh-times label,
	.puh-f {
		display: grid;
		gap: var(--sp-2);
		font-weight: 600;
		font-size: var(--fs-sm);
		min-width: 0;
	}
	.puh-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-4);
	}
	input[type='time'],
	input[type='text'] {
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
	.puh-bad {
		margin: 0;
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.puh-ok {
		margin: 0;
		color: var(--ok);
		font-size: var(--fs-sm);
		font-weight: 600;
	}
</style>
