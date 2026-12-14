<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PartDef, Plate, PrintRun } from '#lib/domain/types.ts';
	import { fmt, partGrams, partRowGrams } from '#lib/domain/index.ts';
	import { parseGrams, partRuns } from '#lib/domain/logrun.ts';
	import { runTargets } from '#lib/domain/actions.ts';
	import type { PlatePartProgress } from '#lib/domain/plate-pieces.ts';
	import { updatePart } from '#lib/client/api.ts';
	import { focusIn } from '#lib/client/focus.ts';
	import { getBuildCtx, filLabel } from './build-context.svelte.ts';
	import Icon from './Icon.svelte';
	import LogRunSheet from './LogRunSheet.svelte';
	import PlateControl from './PlateControl.svelte';
	import RunTable from './RunTable.svelte';
	import Swatch from './Swatch.svelte';

	/**
	 * "Guide and files": everything about a part that is reference or bookkeeping rather than printing,
	 * moved off the Print tab's rows into one sheet (`.ds-modal--sheet`, a bottom sheet on phones): the
	 * maker-guide pages, notes, the file and its copy button, the settings (and per piece walls/infill
	 * and STEP names), the plate, the part's status (the parent's `status` snippet: the existing
	 * StatusBadge with all its menu entries), the weight (estimate and "Enter weight"), who it is
	 * assigned to, and the print log with "Log a print…". The piece tick boxes are NOT here: they stay
	 * on the row, they are part of printing.
	 *
	 * The parent (PartRow) owns the status actions and the dialogs they open; this sheet owns the weight
	 * form, the assignee and the log sheets. Test ids: `part-details`, `add-weight`, `weight-input`,
	 * `weight-save`, `part-weight-sheet`, and the `part-status` badge from the parent's snippet.
	 */
	let {
		part,
		open = $bindable(false),
		plate = null,
		plateNumber = null,
		prog = null,
		plateHeader = false,
		status
	}: {
		part: PartDef;
		open?: boolean;
		/** The plate the row sits under (or the part's first plate). */
		plate?: Plate | null;
		plateNumber?: number | null;
		/** Listed under a plate that carries only some of the part's pieces. */
		prog?: PlatePartProgress | null;
		/** The page groups by plate: the plate's own controls are in its heading. */
		plateHeader?: boolean;
		/** The part's status badge (and its menu), built by the row. */
		status: Snippet;
	} = $props();

	const ctx = getBuildCtx();
	const uid = $props.id();
	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;

	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		weightOpen = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	const st = $derived(ctx.view.state[part.slug]);
	const fil = $derived(ctx.filament(part.role));
	const allPlates = $derived(ctx.view.plates.filter((p) => p.parts.includes(part.slug)));
	const pages = $derived(
		part.guideRefs.map((g) => ({
			...g,
			title: ctx.view.guidePages.find((p) => p.page === g.page)?.title ?? ''
		}))
	);
	const settings = $derived(
		[
			part.walls != null ? `${part.walls} walls` : '',
			part.infill,
			part.supports ? (part.supports === 'Yes' ? 'supports' : 'no supports') : '',
			part.brim ? `${part.brim} brim` : ''
		].filter(Boolean)
	);
	const anyFile = $derived(part.components.some((c) => c.file));

	// File copy button
	let copied = $state('Copy');
	async function copy() {
		try {
			await navigator.clipboard.writeText(part.sourceFile);
			copied = 'Copied';
		} catch {
			copied = 'Select and copy';
		}
		setTimeout(() => (copied = 'Copy'), 1500);
	}

	function openGuide() {
		open = false;
		ctx.openGuide(part.slug);
	}

	// Weight: typed > your slice > MakeGood BOM (domain/accounting.ts partGrams); unknown offers "Add weight".
	const gi = $derived(partGrams(ctx.view, part.slug));
	const rg = $derived(partRowGrams(ctx.view, prog ? plate : null, part.slug));
	const typedG = $derived(st?.manualGrams ?? null);
	let weightOpen = $state(false);
	let wDraft = $state('');
	let wBusy = $state(false);
	const wParsed = $derived(parseGrams(wDraft));
	const wInvalid = $derived(
		wDraft.trim() !== '' && (Number.isNaN(wParsed) || (wParsed ?? 0) > 20000)
	);
	function openWeight() {
		wDraft = typedG ? String(typedG) : '';
		weightOpen = true;
	}
	async function saveWeight(e: Event) {
		e.preventDefault();
		if (wInvalid || wBusy) return;
		// Empty or 0 clears the entry, as the server reads it.
		const value = wParsed && wParsed > 0 ? wParsed : null;
		if (value === null && !typedG) {
			weightOpen = false;
			return;
		}
		wBusy = true;
		const ok = await ctx.act(() => updatePart(ctx.id, part.slug, { manualGrams: value }));
		wBusy = false;
		if (ok) weightOpen = false;
	}
	function clearWeight() {
		wDraft = '';
		void saveWeight(new Event('submit'));
	}
	const weightNote = $derived(
		rg.source === 'user'
			? 'your entry'
			: rg.source === 'slice'
				? 'from your slice'
				: rg.source === 'file'
					? 'from your slicer'
					: rg.source === 'bom'
						? 'estimate from the MakeGood kit'
						: ''
	);

	// Print log
	const log = $derived(partRuns(ctx.view, part.slug));
	function scopeOf(r: PrintRun): string {
		const pieces = r.comps?.length ? `${r.comps.length} of ${part.components.length} pieces` : '';
		if (r.plateNumber == null) return pieces;
		if (pieces) return `Plate ${r.plateNumber} · ${pieces}`;
		const n = runTargets(ctx.view, r).length;
		const total = ctx.view.plates.find((p) => p.number === r.plateNumber)?.parts.length ?? n;
		return `Plate ${r.plateNumber} · ${n >= total ? 'whole plate' : `${n} of ${total} parts`}`;
	}
	let logOpen = $state(false);
	let editing = $state<PrintRun | null>(null);
	let editOpen = $state(false);
	let deleteFirst = $state(false);
	function removeRun(r: PrintRun) {
		editing = r;
		deleteFirst = true;
		editOpen = true;
	}
	function editRun(r: PrintRun) {
		editing = r;
		deleteFirst = false;
		editOpen = true;
	}
	// A plate's own control here when the page has no plate heading for it (grouped by filament or
	// section), or when the plate prints one part per run (the part's own run, a rim).
	const showPlateControl = $derived(ctx.canEdit && !!plate && (!plateHeader || plate.perPartRuns));
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet pds"
	aria-labelledby="{uid}-t"
	data-testid="part-details"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<header class="ds-modal__head pds-head">
			<div class="pds-titles">
				<h2 id="{uid}-t">{part.name}</h2>
				<p class="pds-sub">
					{#if plate}Plate {plate.number}{plate.name ? ` · ${plate.name}` : ''} ·
					{/if}{#if fil}<Swatch hex={fil.hex} tpu={fil.tpu} size="mini" />{/if}
					{filLabel(fil, part.role)}{#if part.custom}
						· Custom{/if}
				</p>
			</div>
			<button
				class="btn ghost pds-x"
				type="button"
				aria-label="Close"
				onclick={() => (open = false)}><Icon name="close" size={18} /></button
			>
		</header>
		<div class="ds-modal__body pds-body">
			<section class="pds-sec">
				<h3>Maker guide</h3>
				<div class="pds-guide">
					{#each pages as g (g.page)}
						<button class="ds-badge" type="button" title={g.text} onclick={openGuide}
							>p{g.page}{g.title ? ` · ${g.title.replace(/:.*/, '')}` : ''}</button
						>
					{/each}
					<button class="btn sm" type="button" onclick={openGuide}>Open in the build guide</button>
				</div>
			</section>

			{#if part.notes.length}
				<section class="pds-sec">
					<h3>Notes</h3>
					<ul class="pds-notes">
						{#each part.notes as n (n)}<li>{n}</li>{/each}
					</ul>
				</section>
			{/if}

			<section class="pds-sec">
				<h3>Print settings and files</h3>
				{#if settings.length}<p class="pds-line">{settings.join(' · ')}</p>{/if}
				<div class="pds-file">
					<code>{part.sourceFile}</code>
					{#if part.sourceFile.includes('.')}
						<button class="btn sm" type="button" onclick={copy}>{copied}</button>
					{/if}
				</div>
				{#if part.components.length}
					<div class="pds-scroll">
						<table class="pds-table">
							<thead>
								<tr
									><th>Piece</th><th>Settings</th>{#if anyFile}<th>STEP file</th>{/if}</tr
								>
							</thead>
							<tbody>
								{#each part.components as c, i (i)}
									<tr
										><td>{c.name}</td><td class="num">{c.settings}</td>{#if anyFile}<td
												class="pds-mono">{c.file ?? ''}</td
											>{/if}</tr
									>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</section>

			<section class="pds-sec">
				<h3>Tracking</h3>
				<dl class="pds-kv">
					<dt>Status</dt>
					<dd>
						{@render status()}
						{#if st?.printedOn && (!prog || prog.status === 'Printed')}<span class="pds-muted"
								>printed {st.printedOn}</span
							>{/if}
					</dd>

					{#if plate}
						<dt>Plate</dt>
						<dd class="pds-plate">
							<span class="pds-muted"
								>{plate.number} ·
								{plate.parts
									.map((s) => ctx.view.parts.find((x) => x.slug === s)?.name ?? s)
									.join(', ')}{allPlates.length > 1 && plateNumber == null
									? ` (also on plates ${allPlates
											.filter((p) => p.number !== plate.number)
											.map((p) => p.number)
											.join(', ')})`
									: ''}</span
							>
							{#if showPlateControl}
								<PlateControl {plate} only={plate.perPartRuns ? part.slug : null} pieces={false} />
							{/if}
						</dd>
					{/if}

					<dt>Weight</dt>
					<dd>
						{#if weightOpen && ctx.canEdit}
							<form class="pds-wedit" onsubmit={saveWeight} use:focusIn>
								<label for="{uid}-w"
									>Weight of {part.name}{part.qty && part.qty > 1 ? `, all ${part.qty} copies` : ''} (g)</label
								>
								<input
									id="{uid}-w"
									type="text"
									inputmode="decimal"
									autocomplete="off"
									placeholder={gi.source === 'bom' ? `~${fmt(gi.total)}` : 'g'}
									aria-invalid={wInvalid}
									data-testid="weight-input"
									bind:value={wDraft}
								/>
								<span class="pds-wbtns">
									<button
										class="btn sm primary"
										type="submit"
										disabled={wInvalid || wBusy}
										data-testid="weight-save">Save</button
									>
									{#if typedG}<button
											class="btn sm"
											type="button"
											disabled={wBusy}
											onclick={clearWeight}>Use the estimate</button
										>{/if}
									<button class="btn sm ghost" type="button" onclick={() => (weightOpen = false)}
										>Cancel</button
									>
								</span>
								{#if wInvalid}<small class="pds-err" role="alert"
										>Enter the grams as a number up to 20000 (for example 162.5).</small
									>{/if}
							</form>
						{:else}
							{#if rg.source === 'none'}
								<span class="pds-muted" data-testid="part-weight-sheet">No weight yet</span>
							{:else}
								<span class="num" data-testid="part-weight-sheet"
									>{rg.approx ? '~' : ''}{fmt(rg.grams)} g
									<span class="pds-muted"
										>{part.qty && part.qty > 1 ? `all ${part.qty} copies` : 'all copies'}{weightNote
											? `, ${weightNote}`
											: ''}</span
									></span
								>
							{/if}
							{#if ctx.canEdit}
								{#if rg.source === 'none'}
									<button
										class="btn sm"
										type="button"
										data-testid="add-weight"
										aria-label="Add the weight of {part.name}"
										onclick={openWeight}>Add weight</button
									>
								{:else}
									<button class="btn sm" type="button" onclick={openWeight}
										>{typedG ? 'Change weight' : 'Enter weight'}</button
									>
								{/if}
							{/if}
						{/if}
					</dd>

					<dt>Assigned to</dt>
					<dd>
						<select
							aria-label="Assigned to"
							disabled={!ctx.canEdit}
							value={st?.assigneeUserId ?? ''}
							onchange={(e) => {
								const v = e.currentTarget.value || null;
								ctx.act(() => updatePart(ctx.id, part.slug, { assigneeUserId: v }));
							}}
						>
							<option value="">Nobody</option>
							{#each ctx.view.members as m (m.userId)}<option value={m.userId}>{m.name}</option
								>{/each}
						</select>
					</dd>
				</dl>
			</section>

			<section class="pds-sec">
				<h3>Print log</h3>
				{#if log.length}
					<RunTable
						runs={log}
						canEdit={ctx.canEdit}
						{scopeOf}
						ondelete={removeRun}
						onedit={editRun}
					/>
				{:else}
					<p class="pds-muted pds-empty">
						No prints logged yet. Logging a success marks the part printed; a failure flags it for
						reprint.
					</p>
				{/if}
				{#if ctx.canEdit}
					<div class="pds-logbtn">
						<button class="btn sm" type="button" onclick={() => (logOpen = true)}
							>Log a print…</button
						>
					</div>
				{/if}
			</section>
		</div>
	{/if}
</dialog>

{#if ctx.canEdit}
	<LogRunSheet
		bind:open={logOpen}
		slugs={[part.slug]}
		startedAt={st?.status === 'Printing' ? st.startedAt : null}
		title="Log print: {part.name}"
	/>
	<LogRunSheet bind:open={editOpen} editRun={editing} {deleteFirst} />
{/if}

<style>
	@media (min-width: 761px) {
		.pds {
			width: min(620px, calc(100vw - 32px));
		}
	}
	.pds-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--sp-5);
		padding-block: var(--sp-6);
		border-bottom: 1px solid var(--line);
	}
	.pds-titles {
		min-width: 0;
	}
	.pds-head h2 {
		font-size: var(--fs-xl);
		overflow-wrap: anywhere;
	}
	.pds-sub {
		margin: var(--sp-1) 0 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pds-x {
		flex: none;
		padding: 0;
		width: 36px;
		min-height: 36px;
	}
	.pds-body {
		display: grid;
		gap: var(--sp-7);
		padding-top: var(--sp-5);
	}
	.pds-sec h3 {
		margin: 0 0 var(--sp-3);
		font: 600 var(--fs-xs) / 1 var(--f-body);
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--muted);
	}
	.pds-guide {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
	}
	.pds-notes {
		margin: 0;
		padding-left: var(--sp-9);
		display: grid;
		gap: var(--sp-2);
	}
	.pds-line {
		margin: 0 0 var(--sp-3);
	}
	.pds-file {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-4);
		margin-bottom: var(--sp-4);
	}
	.pds-file code {
		overflow-wrap: anywhere;
		min-width: 0;
	}
	.pds-scroll {
		overflow-x: auto;
	}
	.pds-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--fs-sm);
	}
	.pds-table th,
	.pds-table td {
		text-align: left;
		padding: var(--sp-2) var(--sp-5) var(--sp-2) 0;
		border-top: 1px solid var(--line);
		vertical-align: top;
	}
	.pds-table th {
		border-top: 0;
		font-weight: 500;
		color: var(--muted);
	}
	.pds-mono {
		font: 400 var(--fs-sm) / 1.3 var(--f-mono);
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.pds-kv {
		display: grid;
		grid-template-columns: minmax(84px, auto) minmax(0, 1fr);
		gap: var(--sp-4) var(--sp-6);
		align-items: center;
		margin: 0;
	}
	.pds-kv dt {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pds-kv dd {
		margin: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-5);
		min-width: 0;
	}
	/* the same field as the app's other selects (global `.detail select`, which styled this one in
	   the old expanded row) */
	.pds-kv select {
		padding: var(--sp-3) var(--sp-4);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		max-width: 100%;
		min-width: 0;
	}
	.pds-plate {
		align-items: flex-start;
	}
	.pds-muted {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pds-empty {
		margin: 0 0 var(--sp-4);
	}
	.pds-logbtn {
		margin-top: var(--sp-4);
	}
	.pds-wedit {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-4);
		font-size: var(--fs-sm);
		flex: 1 1 100%;
	}
	.pds-wedit label {
		flex: 1 1 100%;
		color: var(--muted);
	}
	.pds-wedit input {
		width: 8rem;
	}
	.pds-wbtns {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
	}
	.pds-err {
		flex-basis: 100%;
		color: var(--bad);
	}
	@media (pointer: coarse) {
		.pds-wedit input,
		.pds-kv select {
			font-size: 16px;
			min-height: 44px;
		}
		.pds-x {
			width: 44px;
			min-height: 44px;
		}
	}
</style>
