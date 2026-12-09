<script lang="ts">
	import { putPrinterSchedule } from '#lib/client/api.ts';
	import { DEFAULT_CHANGEOVER_MIN, validateSchedule } from '#lib/domain/schedule-windows.ts';
	import type { PrinterPublic } from '#lib/printers/status.ts';

	/**
	 * The plan's per-printer settings in one compact list: filament slots, "prints TPU" and the changeover
	 * minutes. Editors change them inline and save one printer at a time with the whole-schedule PUT,
	 * keeping its weekly windows and date overrides. Viewers read the list.
	 */
	let {
		printers,
		canEdit,
		viewerTz,
		printersHref,
		onsaved
	}: {
		printers: PrinterPublic[];
		canEdit: boolean;
		viewerTz: string;
		printersHref: string | null;
		onsaved?: () => void;
	} = $props();

	interface Draft {
		slots: string;
		tpu: boolean;
		changeover: string;
	}
	const baseOf = (p: PrinterPublic): Draft => ({
		slots: String(p.planner.schedule?.slots ?? p.planner.defaults.slots),
		tpu: p.planner.schedule?.tpu ?? p.planner.defaults.tpuDefault ?? false,
		changeover: String(p.planner.schedule?.changeoverMin ?? DEFAULT_CHANGEOVER_MIN)
	});
	// Typed values per printer id; a printer without a draft shows what is saved.
	let drafts = $state<Record<string, Draft>>({});
	let saving = $state<string | null>(null);
	let errors = $state<Record<string, string | undefined>>({});
	let done = $state<string | null>(null);

	const draft = (p: PrinterPublic): Draft => drafts[p.id] ?? baseOf(p);
	function edit(p: PrinterPublic, patch: Partial<Draft>) {
		drafts[p.id] = { ...draft(p), ...patch };
		done = null;
	}
	const dirty = (p: PrinterPublic) => {
		const d = drafts[p.id];
		if (!d) return false;
		const b = baseOf(p);
		return d.slots !== b.slots || d.tpu !== b.tpu || d.changeover !== b.changeover;
	};

	async function save(p: PrinterPublic) {
		const d = draft(p);
		const base = p.planner.schedule;
		const r = validateSchedule({
			tz: base?.tz ?? viewerTz,
			windows: base?.windows ?? [],
			slots: d.slots.trim() === '' ? undefined : Number(d.slots),
			tpu: d.tpu,
			changeoverMin: d.changeover.trim() === '' ? undefined : Number(d.changeover)
		});
		if (!r.ok) {
			errors[p.id] = r.error;
			return;
		}
		saving = p.id;
		errors[p.id] = undefined;
		try {
			await putPrinterSchedule(p.id, r.schedule);
			delete drafts[p.id];
			done = p.id;
			onsaved?.();
		} catch (e) {
			errors[p.id] = e instanceof Error ? e.message : 'Could not save';
		} finally {
			saving = null;
		}
	}
</script>

<section class="ppr" data-testid="plan-printers" aria-label="Printers">
	<p class="ppr-lead">
		What the planner assumes about each printer. Weekly hours are set under Hours.
	</p>
	{#if !printers.length}
		<p class="ppr-lead">This workspace has no printers yet.</p>
	{/if}
	<ul class="ppr-list">
		{#each printers as p (p.id)}
			{@const d = draft(p)}
			<li class="ppr-item" data-testid="plan-printer-settings" data-printer={p.id}>
				<b class="ppr-name">{p.name}</b>
				{#if canEdit}
					<div class="ppr-fields">
						<label
							>Filament slots
							<input
								type="text"
								inputmode="numeric"
								autocomplete="off"
								data-testid="printer-slots"
								value={d.slots}
								oninput={(e) => edit(p, { slots: e.currentTarget.value })}
							/>
						</label>
						<label
							>Changeover (min)
							<input
								type="text"
								inputmode="numeric"
								autocomplete="off"
								data-testid="printer-changeover"
								value={d.changeover}
								oninput={(e) => edit(p, { changeover: e.currentTarget.value })}
							/>
						</label>
						<label class="ppr-check">
							<input
								type="checkbox"
								data-testid="printer-tpu"
								checked={d.tpu}
								onchange={(e) => edit(p, { tpu: e.currentTarget.checked })}
							/>
							<span>Prints TPU</span>
						</label>
						<button
							class="btn sm"
							type="button"
							data-testid="printer-save"
							disabled={saving === p.id || !dirty(p)}
							onclick={() => save(p)}>{saving === p.id ? 'Saving…' : 'Save'}</button
						>
					</div>
					{#if errors[p.id]}<p class="ppr-bad" role="alert">{errors[p.id]}</p>{/if}
					{#if done === p.id}<p class="ppr-ok" role="status">Saved.</p>{/if}
				{:else}
					<p class="ppr-read">
						{d.slots} filament {d.slots === '1' ? 'slot' : 'slots'} · {d.tpu
							? 'prints TPU'
							: 'no TPU'} · {d.changeover} min changeover
					</p>
				{/if}
			</li>
		{/each}
	</ul>
	{#if printersHref}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="pill-link" href={printersHref}>Open the Printers page</a>
	{/if}
</section>

<style>
	.ppr {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
		justify-items: start;
	}
	.ppr-lead,
	.ppr-read {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.ppr-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-4);
		width: 100%;
	}
	.ppr-item {
		display: grid;
		gap: var(--sp-3);
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		min-width: 0;
	}
	.ppr-name {
		overflow-wrap: anywhere;
	}
	.ppr-fields {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--sp-4) var(--sp-5);
	}
	.ppr-fields label {
		display: grid;
		gap: var(--sp-2);
		font-weight: 600;
		font-size: var(--fs-sm);
		min-width: 0;
	}
	.ppr-fields input[type='text'] {
		width: 9ch;
		padding: var(--sp-3) var(--sp-4);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
		min-height: 44px;
		box-sizing: border-box;
		max-width: 100%;
	}
	.ppr-check {
		display: flex !important;
		align-items: center;
		gap: var(--sp-3);
		min-height: 44px;
	}
	.ppr-check input {
		width: 20px;
		height: 20px;
		margin: 0;
		accent-color: var(--accent);
	}
	.ppr-bad {
		margin: 0;
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.ppr-ok {
		margin: 0;
		color: var(--ok);
		font-size: var(--fs-sm);
		font-weight: 600;
	}
</style>
