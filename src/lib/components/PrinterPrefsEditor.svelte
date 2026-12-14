<script lang="ts">
	import { putPrinterPrefs } from '#lib/client/api.ts';
	import Icon from './Icon.svelte';
	import { describePrefs, type PrinterPrefs } from '#lib/domain/printer-prefs.ts';
	import {
		draftOf,
		prefsFromDraft,
		samePrefs,
		toggled,
		type PrefDraft,
		type PrefOptions
	} from './plan-prefs.ts';

	/**
	 * Per-printer preferences ("Prefer TPU on this one"): materials, colors of the workspace's builds, color
	 * slots and (optionally) parts. They are soft: the plan favors this printer for a matching plate but uses
	 * another one when that finishes it much sooner, and the plate's details say why. Saves by itself with its
	 * own button (`putPrinterPrefs`), so it sits in the Plan settings' Printers tab and in the schedule sheet
	 * without touching their own saves. Editors only; viewers see the summary line.
	 * Test ids: `prefs-editor` (`data-printer`), `prefs-material-<KEY>`, `prefs-color` (`data-hex`),
	 * `prefs-role` (`data-role`), `prefs-part` (`data-part`), `prefs-save`, `prefs-clear`, `prefs-summary`,
	 * `prefs-saved`, `prefs-error`.
	 */
	let {
		printerId,
		printerName,
		prefer,
		options,
		tz,
		tpu = null,
		canEdit,
		onsaved
	}: {
		printerId: string;
		printerName: string;
		prefer: PrinterPrefs | null | undefined;
		options: PrefOptions;
		/** Time zone for a printer with no schedule yet (the viewer's). */
		tz?: string;
		/** The schedule's "Prints TPU": true / false, null = Not set. Only an explicit false makes a TPU preference useless. */
		tpu?: boolean | null;
		canEdit: boolean;
		onsaved?: (prefs: PrinterPrefs | null) => void;
	} = $props();

	const uid = $props.id();
	// svelte-ignore state_referenced_locally
	let draft = $state<PrefDraft>(draftOf(prefer));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let saved = $state(false);
	/** null until the maker folds the parts list; the picked parts decide only until then. */
	let partsOpen = $state<boolean | null>(null);

	const built = $derived(prefsFromDraft(draft));
	const dirty = $derived(built.ok ? !samePrefs(built.prefs, prefer) : true);
	const summary = $derived(describePrefs(prefer));

	// What was saved elsewhere (another device, another tab) replaces an untouched draft.
	// svelte-ignore state_referenced_locally
	let last = $state(prefer);
	$effect(() => {
		if (prefer !== last) {
			if (!dirty) draft = draftOf(prefer);
			last = prefer;
		}
	});

	function flip(list: keyof PrefDraft, item: string) {
		draft[list] = toggled(draft[list], item);
		saved = false;
		error = null;
	}
	const colorList = $derived([
		...options.colors,
		...draft.colors
			.filter((h) => !options.colors.some((c) => c.hex === h))
			.map((hex) => ({ hex, name: hex }))
	]);
	const materialList = $derived([
		...options.materials,
		...draft.materials.filter((m) => !options.materials.includes(m))
	]);
	const roleList = $derived([
		...options.roles,
		...draft.roles
			.filter((k) => !options.roles.some((r) => r.key === k))
			.map((key) => ({ key, label: key, hex: null as string | null }))
	]);

	async function save(clear = false) {
		const r = clear ? { ok: true as const, prefs: null } : built;
		if (!r.ok) {
			error = r.error;
			return;
		}
		saving = true;
		error = null;
		try {
			const res = await putPrinterPrefs(printerId, r.prefs, tz);
			draft = draftOf(res.prefer);
			last = res.prefer;
			saved = true;
			onsaved?.(res.prefer);
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not save the preferences';
		} finally {
			saving = false;
		}
	}
</script>

<div class="ppe" data-testid="prefs-editor" data-printer={printerId}>
	{#if !canEdit}
		<p class="ppe-sum" data-testid="prefs-summary">
			{summary ? `Prefers ${summary}.` : 'No preferences.'}
		</p>
	{:else}
		<p class="ppe-lead">
			Prefer a kind of print on {printerName}. The plan favors it there, but still uses another
			printer when that finishes the plate much sooner.
		</p>
		<fieldset class="ppe-set">
			<legend>Materials (for example TPU)</legend>
			<div class="ppe-chips">
				{#each materialList as m (m)}
					<button
						type="button"
						class="ppe-chip"
						aria-pressed={draft.materials.includes(m)}
						data-testid="prefs-material-{m}"
						onclick={() => flip('materials', m)}>{m}</button
					>
				{/each}
			</div>
		</fieldset>
		{#if draft.materials.includes('TPU') && tpu === false}
			<p class="ppe-warn" role="status" data-testid="prefs-tpu-warn">
				{printerName} is set not to print TPU, so this preference has no effect. Set "Prints TPU" to Yes
				or Not set first.
			</p>
		{/if}
		<fieldset class="ppe-set">
			<legend>Colors</legend>
			{#if colorList.length}
				<div class="ppe-chips">
					{#each colorList as c (c.hex)}
						<button
							type="button"
							class="ppe-chip"
							aria-pressed={draft.colors.includes(c.hex)}
							data-testid="prefs-color"
							data-hex={c.hex}
							onclick={() => flip('colors', c.hex)}
						>
							<i class="ppe-sw" style:background={c.hex} aria-hidden="true"></i>
							<span>{c.name}</span>
						</button>
					{/each}
				</div>
			{:else}
				<p class="ppe-none">No colors in this workspace's builds yet.</p>
			{/if}
		</fieldset>
		{#if roleList.length}
			<fieldset class="ppe-set">
				<legend>Color slots</legend>
				<div class="ppe-chips">
					{#each roleList as r (r.key)}
						<button
							type="button"
							class="ppe-chip"
							aria-pressed={draft.roles.includes(r.key)}
							data-testid="prefs-role"
							data-role={r.key}
							onclick={() => flip('roles', r.key)}
						>
							{#if r.hex}<i class="ppe-sw" style:background={r.hex} aria-hidden="true"></i>{/if}
							<span>{r.label}</span>
						</button>
					{/each}
				</div>
			</fieldset>
		{/if}
		{#if options.parts.length}
			<details
				class="ppe-parts"
				open={partsOpen ?? draft.parts.length > 0}
				ontoggle={(e) => (partsOpen = e.currentTarget.open)}
			>
				<summary aria-expanded={partsOpen ?? draft.parts.length > 0}
					><span class="ppe-chev" aria-hidden="true"><Icon name="chevron" size={14} /></span>Parts
					(optional){draft.parts.length ? `: ${draft.parts.length} picked` : ''}</summary
				>
				<div class="ppe-chips">
					{#each options.parts as p (p.slug)}
						<button
							type="button"
							class="ppe-chip"
							aria-pressed={draft.parts.includes(p.slug)}
							data-testid="prefs-part"
							data-part={p.slug}
							onclick={() => flip('parts', p.slug)}>{p.name}</button
						>
					{/each}
				</div>
			</details>
		{/if}
		<div class="ppe-foot">
			<button
				class="btn sm primary"
				type="button"
				data-testid="prefs-save"
				disabled={saving || !dirty || !built.ok}
				aria-describedby={error ? `${uid}-err` : undefined}
				onclick={() => save()}>{saving ? 'Saving…' : 'Save preferences'}</button
			>
			{#if summary}
				<button
					class="btn sm ghost"
					type="button"
					data-testid="prefs-clear"
					disabled={saving}
					onclick={() => save(true)}>Clear</button
				>
			{/if}
			<span class="ppe-sum" data-testid="prefs-summary"
				>{summary ? `Prefers ${summary}.` : 'No preferences set.'}</span
			>
		</div>
		{#if !built.ok}<p class="ppe-bad" role="alert">{built.error}</p>{/if}
		{#if error}<p class="ppe-bad" id="{uid}-err" role="alert" data-testid="prefs-error">
				{error}
			</p>{/if}
		{#if saved && !error}<p class="ppe-ok" role="status" data-testid="prefs-saved">Saved.</p>{/if}
	{/if}
</div>

<style>
	.ppe {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
	}
	.ppe-lead,
	.ppe-sum,
	.ppe-none {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.ppe-set {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.ppe-set legend,
	.ppe-parts > summary {
		padding: 0;
		font-size: var(--fs-sm);
		font-weight: 600;
	}
	/* Native marker hidden; the chevron icon in the summary turns a quarter when the disclosure opens. */
	.ppe-parts > summary::-webkit-details-marker {
		display: none;
	}
	.ppe-parts > summary::marker {
		content: '';
	}
	.ppe-chev {
		display: inline-flex;
		flex: none;
		margin-right: var(--sp-3);
		color: var(--muted);
		transition: transform 0.15s;
	}
	.ppe-parts[open] > summary .ppe-chev {
		transform: rotate(90deg);
	}
	@media (prefers-reduced-motion: reduce) {
		.ppe-chev {
			transition: none;
		}
	}
	.ppe-warn {
		margin: 0;
		padding: var(--sp-3) var(--sp-5);
		border-left: 4px solid var(--warn);
		background: var(--warn-soft);
		color: var(--ink);
		font-size: var(--fs-sm);
	}
	.ppe-parts > summary {
		list-style: none;
		cursor: pointer;
		min-height: 32px;
		display: flex;
		align-items: center;
	}
	.ppe-chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
		min-width: 0;
	}
	.ppe-parts[open] > summary {
		margin-bottom: var(--sp-3);
	}
	.ppe-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		min-height: 36px;
		max-width: 100%;
		padding: 0 var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-pill);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		font-size: var(--fs-sm);
		cursor: pointer;
		overflow-wrap: anywhere;
		text-align: left;
	}
	.ppe-chip[aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 1px var(--accent);
		font-weight: 600;
	}
	.ppe-chip:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	@media (pointer: coarse) {
		.ppe-chip {
			min-height: 44px;
		}
	}
	.ppe-sw {
		flex: none;
		width: 16px;
		height: 16px;
		border-radius: 4px;
		box-shadow: inset 0 0 0 1px var(--ptl-edge);
	}
	.ppe-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-4);
	}
	.ppe-bad {
		margin: 0;
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.ppe-ok {
		margin: 0;
		color: var(--ok);
		font-size: var(--fs-sm);
		font-weight: 600;
	}
</style>
