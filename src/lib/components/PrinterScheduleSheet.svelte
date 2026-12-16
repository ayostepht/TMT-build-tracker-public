<script lang="ts" module>
	import { COMMON_MATERIALS, type PrefOptions } from './plan-prefs.ts';

	/** Outside a build only materials and the kit's color slots can be offered; the Plan settings add the build's colors. */
	export const kitPrefOptions: PrefOptions = {
		materials: COMMON_MATERIALS,
		colors: [],
		roles: [
			{ key: 'primary', label: 'Primary', hex: null },
			{ key: 'accent', label: 'Accent', hex: null },
			{ key: 'soft', label: 'Soft', hex: null },
			{ key: 'tire', label: 'Tire', hex: null }
		],
		parts: []
	};
</script>

<script lang="ts">
	import Icon from './Icon.svelte';
	import { putPrinterSchedule } from '#lib/client/api.ts';
	import { DAY_ORDER, DAY_SHORT } from '#lib/domain/schedule-summary.ts';
	import {
		DEFAULT_CHANGEOVER_MIN,
		MAX_WINDOWS,
		validateSchedule,
		type PrinterSchedule,
		type ScheduleWindow
	} from '#lib/domain/schedule-windows.ts';
	import type { PrinterPlannerDefaults } from '#lib/printers/planner-defaults.ts';
	import PrinterPrefsEditor from './PrinterPrefsEditor.svelte';
	import TpuSwitch, { tpuChoiceOf, tpuValueOf, type TpuChoice } from './TpuSwitch.svelte';
	/**
	 * "When can someone be here?": a printer's weekly windows, time zone and planner properties, in a
	 * bottom sheet (editors). Saves to the workspace setting; never talks to the printer.
	 */
	let {
		open = $bindable(false),
		printerId,
		printerName,
		schedule,
		defaults,
		showPrefs = true,
		onsaved
	}: {
		open?: boolean;
		printerId: string;
		printerName: string;
		schedule: PrinterSchedule | null;
		defaults: PrinterPlannerDefaults;
		/** The Prefers editor at the bottom; the printer's page has it in its own sheet instead. */
		showPrefs?: boolean;
		onsaved?: () => void;
	} = $props();

	const uid = $props.id();
	const prefOptions = kitPrefOptions;
	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;

	let windows = $state<ScheduleWindow[]>([]);
	let tz = $state('');
	let slots = $state('1');
	let tpu = $state<TpuChoice>('unset');
	let changeover = $state(String(DEFAULT_CHANGEOVER_MIN));
	let saving = $state(false);
	let error = $state<string | null>(null);

	function phoneZone(): string {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		} catch {
			return 'UTC';
		}
	}

	function fill() {
		windows = (schedule?.windows ?? []).map((w) => ({ ...w, days: [...w.days] }));
		tz = schedule?.tz ?? phoneZone();
		slots = String(schedule?.slots ?? defaults.slots);
		tpu = tpuChoiceOf(schedule?.tpu);
		changeover = String(schedule?.changeoverMin ?? DEFAULT_CHANGEOVER_MIN);
		error = null;
	}

	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			fill();
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	function toggleDay(w: ScheduleWindow, d: number) {
		w.days = w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d];
	}
	function addWindow() {
		if (windows.length >= MAX_WINDOWS) return;
		windows.push({ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' });
	}

	const built = $derived.by(() => {
		const sl = Number(slots);
		const co = Number(changeover);
		return validateSchedule({
			tz: tz.trim(),
			windows,
			slots: slots.trim() === '' ? undefined : sl,
			tpu: tpuValueOf(tpu),
			changeoverMin: changeover.trim() === '' ? undefined : co
		});
	});

	async function save() {
		if (!built.ok) {
			error = built.error;
			return;
		}
		saving = true;
		error = null;
		try {
			await putPrinterSchedule(printerId, built.schedule);
			open = false;
			onsaved?.();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not save the schedule';
		} finally {
			saving = false;
		}
	}
	async function clear() {
		saving = true;
		error = null;
		try {
			await putPrinterSchedule(printerId, null);
			open = false;
			onsaved?.();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not clear the schedule';
		} finally {
			saving = false;
		}
	}
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-t"
	data-testid="schedule-sheet"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<div class="psh">
			<header class="ds-modal__head psh-head">
				<h2 id="{uid}-t">When can someone be here?</h2>
				<button
					class="psh-x ds-hit"
					type="button"
					aria-label="Cancel"
					onclick={() => (open = false)}><Icon name="close" size={22} /></button
				>
			</header>
			<div class="ds-modal__body psh-body">
				<p class="psh-lead">
					{printerName}: the times a person is at the printer to take a print off and start the
					next. The planner only starts prints inside these times. With none, the printer counts as
					always attended.
				</p>

				<ul class="psh-wins">
					{#each windows as w, i (i)}
						<li class="psh-win" data-testid="schedule-window">
							<div class="psh-days" role="group" aria-label="Days of window {i + 1}">
								{#each DAY_ORDER as d (d)}
									<button
										type="button"
										class="psh-chip"
										class:on={w.days.includes(d)}
										aria-pressed={w.days.includes(d)}
										data-testid="schedule-day-{d}"
										onclick={() => toggleDay(w, d)}>{DAY_SHORT[d]}</button
									>
								{/each}
							</div>
							<div class="psh-times">
								<label
									>From <input
										type="time"
										step="60"
										required
										data-testid="schedule-start"
										bind:value={w.start}
									/></label
								>
								<label
									>To <input
										type="time"
										step="60"
										required
										data-testid="schedule-end"
										bind:value={w.end}
									/></label
								>
								<button
									class="btn ghost sm"
									type="button"
									aria-label="Remove window {i + 1}"
									data-testid="schedule-remove"
									onclick={() => windows.splice(i, 1)}>Remove</button
								>
							</div>
						</li>
					{/each}
				</ul>
				<button
					class="btn sm"
					type="button"
					data-testid="schedule-add"
					disabled={windows.length >= MAX_WINDOWS}
					onclick={addWindow}>Add a time window</button
				>
				<p class="psh-hint">A window that ends earlier than it starts runs into the next day.</p>

				<div class="psh-fields">
					<label class="psh-f"
						>Time zone
						<input
							type="text"
							autocomplete="off"
							autocapitalize="off"
							spellcheck="false"
							data-testid="schedule-tz"
							bind:value={tz}
						/>
					</label>
					<label class="psh-f"
						>Filament slots
						<input
							type="text"
							inputmode="numeric"
							autocomplete="off"
							data-testid="schedule-slots"
							bind:value={slots}
						/>
					</label>
					<label class="psh-f"
						>Changeover (minutes)
						<input
							type="text"
							inputmode="numeric"
							autocomplete="off"
							data-testid="schedule-changeover"
							bind:value={changeover}
						/>
					</label>
				</div>
				<TpuSwitch
					value={tpu}
					modelDefaultYes={defaults.tpuDefault === true}
					onchange={(v) => (tpu = v)}
				/>

				{#if error}<p class="psh-bad" role="alert" data-testid="schedule-error">{error}</p>{/if}

				{#if showPrefs}<h3 class="psh-h3">Prefers</h3>
					<PrinterPrefsEditor
						{printerId}
						{printerName}
						prefer={schedule?.prefer}
						options={prefOptions}
						tz={tz.trim() || undefined}
						tpu={tpu === 'no' ? false : tpu === 'yes' ? true : null}
						canEdit
						{onsaved}
					/>{/if}
			</div>
			<footer class="ds-modal__foot psh-foot">
				<button
					class="btn primary"
					type="button"
					data-testid="schedule-save"
					disabled={saving}
					onclick={save}>Save</button
				>
				{#if schedule}
					<button
						class="btn"
						type="button"
						data-testid="schedule-clear"
						disabled={saving}
						onclick={clear}>Clear schedule</button
					>
				{/if}
				<button class="btn ghost" type="button" onclick={() => (open = false)}>Cancel</button>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.psh-h3 {
		margin: var(--sp-6) 0 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.psh-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.psh-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.psh-x {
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
	.psh-body {
		display: grid;
		gap: var(--sp-5);
		justify-items: start;
	}
	.psh-lead,
	.psh-hint {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.psh-wins {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-5);
		width: 100%;
	}
	.psh-win {
		display: grid;
		gap: var(--sp-4);
		padding: var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
	}
	.psh-days {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2);
	}
	.psh-chip {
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
	.psh-chip.on {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--on-fill);
	}
	.psh-times {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--sp-5);
	}
	.psh-times label,
	.psh-f {
		display: grid;
		gap: var(--sp-2);
		font-weight: 600;
		font-size: var(--fs-sm);
	}
	.psh-fields {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-5);
		width: 100%;
	}
	.psh-f {
		flex: 1 1 140px;
	}
	.psh-f:first-child {
		flex-basis: 100%;
	}
	input[type='time'],
	input[type='text'] {
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		min-height: 44px;
		box-sizing: border-box;
		max-width: 100%;
	}
	@media (pointer: coarse) {
		input[type='time'],
		input[type='text'] {
			font-size: 16px;
		}
	}
	.psh-bad {
		margin: 0;
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.psh-foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
	@media (max-width: 760px) {
		.psh-foot :global(.btn) {
			flex: 1 1 100%;
		}
	}
</style>
