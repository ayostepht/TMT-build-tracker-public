<script lang="ts">
	import { PART_STATUSES, type PartDef } from '#lib/domain/types.ts';
	import { fmt, partRowGrams, plateOf, platePartProgress } from '#lib/domain/index.ts';
	import { loggedPieces, plateRunsBlocker, printingPieces } from '#lib/domain/actions.ts';
	import { updatePart } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import Icon from './Icon.svelte';
	import PartDetailsSheet from './PartDetailsSheet.svelte';
	import { plateStatusWord, stateTone } from './plate-state.ts';
	import Swatch from './Swatch.svelte';
	import LogRunSheet from './LogRunSheet.svelte';
	import PlateControl from './PlateControl.svelte';
	import PlateRunsSheet from './PlateRunsSheet.svelte';
	import PlanSheet from './PlanSheet.svelte';
	import { isSoloPlate } from './solo-plate.ts';
	import PartPiecesAction, { piecesOffered } from './PartPiecesAction.svelte';
	import StatusBadge from './StatusBadge.svelte';
	import PlatePiecesSheet from './PlatePiecesSheet.svelte';
	import StartOnPrinter from './StartOnPrinter.svelte';
	import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';

	let {
		part,
		focus = false,
		justNow = false,
		plateHeader = false,
		plateNumber = null,
		anchor = true
	}: {
		part: PartDef;
		focus?: boolean;
		/** Became Printed during this visit while Printed parts are hidden. */ justNow?: boolean;
		/** The page shows this part's plate heading (with its own printer confirmation). */
		plateHeader?: boolean;
		/** The plate whose group lists this row (a part on several plates shows in each); null = its first plate. */
		plateNumber?: number | null;
		/** This row carries the `#part-slug` anchor: false for the repeats of a part listed in several groups. */
		anchor?: boolean;
	} = $props();

	const ctx = getBuildCtx();
	const uid = $props.id();
	let open = $state(false);
	// Set by the Print tab when a #part-slug link points here: expand the pieces (a part with none just
	// flashes) and flash the row.
	$effect(() => {
		if (focus && part.components.length) open = true;
	});

	const st = $derived(ctx.view.state[part.slug]);
	const fil = $derived(ctx.filament(part.role));
	const plate = $derived(
		(plateNumber != null ? ctx.view.plates.find((p) => p.number === plateNumber) : null) ??
			plateOf(ctx.view, part.slug)
	);
	// Every plate holding the part: the chip names them all unless a plate group already says which.
	const allPlates = $derived(ctx.view.plates.filter((p) => p.parts.includes(part.slug)));
	const onPrinter = $derived(printingPieces(ctx.view, part.slug));
	// Listed under a plate that carries only some of this part's pieces: that plate's own status and
	// "n of y pieces" (null for a whole part, or outside a plate group).
	const prog = $derived(
		plateNumber != null ? platePartProgress(ctx.view, plateNumber, part.slug) : null
	);
	const rowStatus = $derived(prog?.status ?? st?.status ?? 'To print');
	let assignOpen = $state(false);
	let splitLogOpen = $state(false);
	// "Pieces on this plate…" applies to a multi-piece part that is on two or more plates.
	const canAssign = $derived(
		ctx.canEdit &&
			ctx.view.build.kind === 'build' &&
			part.components.length >= 2 &&
			allPlates.length >= 2 &&
			!allPlates.some((p) => p.perPartRuns || p.runs > 1)
	);
	// Pieces a Success print log covers: ticked and locked until that log is deleted or undone.
	const locked = $derived(new Set(loggedPieces(ctx.view, part.slug)));
	const doneComps = $derived(
		part.components.filter((_, i) => st?.comps[i] || locked.has(i)).length
	);
	const store = printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id);
	const hasPrinter = $derived(store.printers.some((p) => p.enabled));
	let where = $state(false);
	let piecesPicking = $state(false);
	// A part's badge always has other statuses to offer, so the item never creates the menu.
	const canSkip = $derived(ctx.canEdit && !!st && st.status !== 'Printing');
	// Print tab by plate, plate with this one part: this badge stands for the plate (heading has none),
	// so Printing / Printed / To print run PlateControl's plate-level paths (log sheet, printer dialog, Undo).
	const solo = $derived(plateHeader && isSoloPlate(plate));
	let plateCtl = $state<{ pick: (s: string) => void }>();
	// A solo plate has no heading menu: its part's menu offers the plate's "Number of prints…" (a plate
	// that holds all the copies of a part, like the tires, may be split over more prints).
	let runsOpen = $state(false);
	// ... and "Plan for printer…" (the heading chip shows the result).
	let planOpen = $state(false);
	const canPlan = $derived(
		ctx.canEdit &&
			solo &&
			!!plate &&
			ctx.view.build.kind === 'build' &&
			!!ctx.view.planPrinters?.length
	);
	const canSetRuns = $derived(ctx.canEdit && solo && !!plate && !plateRunsBlocker(ctx.view, plate));
	// N identical copies (the tires): "Printing" asks how many are in this print (default: all that are
	// left) instead of marking the whole part; the sheet's "all" comes back through `startWhole`.
	function pickStatus(s: string) {
		if (s === 'Printing' && part.copies && piecesOffered(ctx, part.slug, plateNumber)) {
			piecesPicking = true;
			return;
		}
		startWhole(s);
	}
	// Printing: with a printer connected (and the part on a plate) ask where; else mark it directly.
	function startWhole(s: string) {
		if (solo && plateCtl) {
			const takeOff = s === 'To print' && st?.status === 'Printing';
			if (s === 'Printing' || s === 'Printed' || takeOff) return plateCtl.pick(s);
		}
		// A part split over plates, listed under one of them: its status acts on that plate's pieces.
		if (prog && plate && !solo) {
			if (s === 'Printing') {
				if (hasPrinter) where = true;
				else void ctx.startParts([part.slug], part.name, undefined, plate.number);
				return;
			}
			if (s === 'Printed') {
				splitLogOpen = true;
				return;
			}
			if (s === 'To print' && prog.status === 'Printing') {
				void ctx.takeOffParts([part.slug], part.name);
				return;
			}
		}
		if (s === 'Printing' && hasPrinter && plate) where = true;
		else void ctx.setPartStatus(part.slug, s as (typeof PART_STATUSES)[number]);
	}

	// The weight on the row: typed > your slice > MakeGood BOM (domain/accounting.ts partGrams). Under a
	// plate that carries only some pieces: that plate's own figure for the part when it has one (what
	// accounting counts), else the part's grams times its share of the pieces; the whole figure elsewhere.
	// Entering a weight lives in the details sheet.
	const rg = $derived(partRowGrams(ctx.view, prog ? plate : null, part.slug));

	// The row shows a status word only when it says something the plate's heading does not: the part
	// differs from its plate (a Reprint on one part), or there is no plate heading (grouped by filament
	// or section) and the part is past To print.
	const plateWord = $derived(plateHeader && plate ? plateStatusWord(ctx.view, plate) : null);
	const showState = $derived(plateWord ? rowStatus !== plateWord : rowStatus !== 'To print');
	const settings = $derived(
		[
			part.walls != null ? `${part.walls} walls` : '',
			part.infill,
			part.supports ? (part.supports === 'Yes' ? 'supports' : 'no supports') : '',
			part.brim ? `${part.brim} brim` : ''
		].filter(Boolean)
	);
	const hasPieces = $derived(part.components.length > 0);
	const piecesTotal = $derived(prog ? prog.of : part.components.length);
	const piecesDone = $derived(prog ? prog.done : doneComps);
	const piecesText = $derived(
		`${prog ? `${prog.done} of ${prog.of}` : `${doneComps}/${part.components.length}`} pieces${
			(prog ? rowStatus === 'Printing' : true) && onPrinter ? ` · ${onPrinter.length} printing` : ''
		}`
	);
	let sheetOpen = $state(false);
	// The details sheet (a dialog and its log sheets) is built on the first open, not for every row.
	let sheetSeen = $state(false);
	$effect(() => {
		if (sheetOpen) sheetSeen = true;
	});
</script>

<div
	class="pr"
	class:flash={focus}
	class:pr-just={justNow}
	id={anchor ? `part-${part.slug}` : undefined}
	data-s={rowStatus}
	data-id={part.slug}
>
	<button
		class="ds-rules__row pr-row"
		type="button"
		aria-label="Details for {part.name}"
		aria-describedby={hasPieces ? `${uid}-x` : undefined}
		aria-expanded={hasPieces ? open : undefined}
		aria-controls={hasPieces && open ? `${uid}-pieces` : undefined}
		aria-haspopup={hasPieces ? undefined : 'dialog'}
		data-testid="print-part-row"
		onclick={() => (hasPieces ? (open = !open) : (sheetOpen = true))}
	>
		<span class="pr-name">
			{#if fil}<Swatch hex={fil.hex} tpu={fil.tpu} size="mini" />{/if}
			<span class="pr-title"
				>{part.name}{#if part.qty && part.qty > 1}<em class="pr-qty">×{part.qty}</em>{/if}</span
			>
			{#if part.custom}<span class="pr-custom" data-testid="part-custom">Custom</span>{/if}
			{#if !plateHeader && plate}<span class="pr-plate" title="Plate in the print profile"
					>{plateNumber != null || allPlates.length < 2
						? `Plate ${plate.number}`
						: `Plates ${allPlates.map((p) => p.number).join(' + ')}`}</span
				>{/if}
			{#if showState}<span
					class="ds-state {stateTone(rowStatus)}"
					data-testid="part-state"
					data-status={rowStatus}>{rowStatus}</span
				>{/if}
			{#if justNow && rowStatus === 'Printed'}<span
					class="pr-just-label"
					data-testid="printed-just-now">Printed just now</span
				>{/if}
		</span>
		<span class="pr-set"
			>{[
				...settings,
				st?.printedOn && (!prog || prog.status === 'Printed') ? `printed ${st.printedOn}` : ''
			]
				.filter(Boolean)
				.join(' · ')}</span
		>
		<span class="pr-w num">
			{#if rg.source === 'none'}
				<span class="pr-none" data-testid="part-weight-none"
					>{ctx.canEdit ? 'no weight yet' : 'weight n/a'}</span
				>
			{:else}
				<span
					data-testid="part-weight"
					title={rg.basis === 'plate'
						? "This plate's own figure"
						: rg.basis === 'plate-share'
							? "This part's share of this plate's figure"
							: `${rg.basis === 'pieces' ? 'The pieces on this plate, all' : 'All'} ${
									part.qty && part.qty > 1 ? `${part.qty} copies` : 'copies'
								}${rg.source === 'bom' ? ', estimate from the MakeGood kit' : ''}${
									rg.source === 'user'
										? ', your entry'
										: rg.source === 'slice'
											? ', from your slice'
											: rg.source === 'file'
												? ', from your slicer'
												: ''
								}`}>{rg.approx ? '~' : ''}{fmt(rg.grams)} g</span
				>
			{/if}
		</span>
		<span class="pr-x" id="{uid}-x">
			{#if hasPieces}<span
					class="pr-cnt"
					class:pr-cnt-done={piecesDone >= piecesTotal}
					data-testid="part-pieces">{piecesText}</span
				>{/if}
		</span>
		<span class="pr-chev" class:pr-chev-open={open} aria-hidden="true"
			><Icon name="chevron" size={16} /></span
		>
	</button>
	{#if hasPieces && open}
		<div class="ds-rules__sub pr-pieces" id="{uid}-pieces">
			<ul class="pr-ticks">
				{#each part.components as c, i (i)}
					<li>
						<label class="pr-tick">
							<input
								type="checkbox"
								checked={!!st?.comps[i] || locked.has(i)}
								disabled={!ctx.canEdit || locked.has(i)}
								title={locked.has(i) ? 'Logged in the print log' : undefined}
								aria-describedby={locked.has(i) ? `${uid}-lock-${i}` : undefined}
								onchange={(e) => {
									const on = e.currentTarget.checked;
									// Only this piece goes to the server (it merges into the current ticks), so a
									// quick second tick never overwrites the first. The count updates at once.
									ctx.act(() => updatePart(ctx.id, part.slug, { comp: { index: i, on } }), {
										patches: [{ slug: part.slug, comps: { ...st?.comps, [i]: on } }]
									});
								}}
							/>
							<span
								>{c.name}{#if onPrinter?.includes(i)}<small class="pr-note">
										· on the printer</small
									>{/if}{#if locked.has(i)}<span
										class="pr-logged"
										id="{uid}-lock-{i}"
										data-testid="piece-logged">logged</span
									>{/if}</span
							>
						</label>
					</li>
				{/each}
			</ul>
			<div class="pr-foot">
				<button class="btn sm" type="button" onclick={() => (sheetOpen = true)}
					>Guide and files</button
				>
			</div>
		</div>
	{/if}
	{#if solo && ctx.canEdit && plate}
		<PlateControl bind:this={plateCtl} {plate} pieces={false} bare />
	{/if}
	{#if canPlan && plate}
		<PlanSheet bind:open={planOpen} {plate} />
	{/if}
	{#if canSetRuns && plate}
		<PlateRunsSheet bind:open={runsOpen} {plate} />
	{/if}
	{#if canAssign}
		<PlatePiecesSheet slug={part.slug} bind:open={assignOpen} {plateNumber} />
	{/if}
	{#if hasPieces}
		<PartPiecesAction
			slug={part.slug}
			{plateNumber}
			bind:picking={piecesPicking}
			onwhole={() => startWhole('Printing')}
		/>
	{/if}
	{#if ctx.canEdit && prog && plate}
		<LogRunSheet
			bind:open={splitLogOpen}
			quick
			plateNumber={plate.number}
			slugs={[part.slug]}
			comps={onPrinter ?? prog.pieces}
			startedAt={prog.status === 'Printing' ? (st?.startedAt ?? null) : null}
			title="Log a print: {prog.of} of {part.components
				.length} pieces of {part.name}, plate {plate.number}"
		/>
	{/if}
	{#if ctx.canEdit && plate}
		<StartOnPrinter
			bind:open={where}
			slugs={[part.slug]}
			plateNumber={plate.number}
			label={part.name}
			confirm={!open && !sheetOpen && !plateHeader}
		/>
	{/if}
	{#if sheetSeen}
		<PartDetailsSheet bind:open={sheetOpen} {part} {plate} {plateNumber} {prog} {plateHeader}>
			{#snippet status()}
				<StatusBadge
					label={part.name}
					status={rowStatus}
					options={[...PART_STATUSES]}
					interactive={ctx.canEdit}
					onpick={pickStatus}
					extras={[
						...(canSkip
							? [
									{
										label: 'Not printing this part',
										testid: 'part-skip',
										ariaLabel: `Not printing ${part.name}`,
										run: () => void ctx.skipParts([part.slug], part.name)
									}
								]
							: []),
						...(canSetRuns
							? [
									{
										label: 'Number of prints…',
										testid: 'plate-runs-menu',
										ariaLabel: `Number of prints for plate ${plate?.number}`,
										run: () => (runsOpen = true)
									}
								]
							: []),
						...(canPlan
							? [
									{
										label: 'Plan for printer…',
										testid: 'plate-plan',
										ariaLabel: `Plan plate ${plate?.number} for a printer`,
										run: () => (planOpen = true)
									}
								]
							: []),
						...(canAssign
							? [
									{
										label: plateNumber != null ? 'Pieces on this plate…' : 'Pieces per plate…',
										testid: 'part-plate-pieces',
										ariaLabel: `Which pieces of ${part.name} are on which plate`,
										run: () => (assignOpen = true)
									}
								]
							: []),
						...(part.components.length && piecesOffered(ctx, part.slug, plateNumber)
							? [
									{
										label: 'Print some pieces…',
										testid: 'part-print-some',
										ariaLabel: `Print some pieces of ${part.name}`,
										run: () => (piecesPicking = true)
									}
								]
							: [])
					]}
					testid="part-status"
					small
				/>
			{/snippet}
		</PartDetailsSheet>
	{/if}
</div>

<style>
	.pr {
		border-top: 1px solid var(--line);
		scroll-margin-top: 120px;
		min-width: 0;
	}
	.pr-row {
		display: grid;
		grid-template-columns: minmax(200px, 1.1fr) minmax(0, 1.4fr) 96px minmax(84px, auto) 20px;
		align-items: center;
		gap: var(--sp-5);
		border-top: 0;
	}
	.pr-name {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--sp-1) var(--sp-4);
		min-width: 0;
		font-weight: 600;
	}
	.pr-title {
		overflow-wrap: anywhere;
	}
	.pr-title em {
		margin-inline-start: 0.25em;
		font-style: normal;
		font-weight: 400;
		color: var(--muted);
	}
	.pr-custom,
	.pr-plate {
		font-weight: 500;
		font-size: var(--fs-xs);
		color: var(--muted);
	}
	.pr-set {
		font-size: var(--fs-sm);
		color: var(--muted);
		min-width: 0;
	}
	.pr-w {
		font-size: var(--fs-sm);
		color: var(--muted);
		text-align: right;
		white-space: nowrap;
	}
	.pr-x {
		font-size: var(--fs-sm);
		white-space: nowrap;
		text-align: right;
	}
	.pr-cnt {
		color: var(--warn);
		font-weight: 600;
	}
	.pr-cnt-done {
		color: var(--ok);
	}
	.pr-chev {
		display: inline-flex;
		color: var(--muted);
		transition: transform 0.15s;
	}
	.pr-chev-open {
		transform: rotate(90deg);
	}
	@media (prefers-reduced-motion: reduce) {
		.pr-chev {
			transition: none;
		}
	}
	@media (max-width: 760px) {
		.pr-row {
			grid-template-columns: minmax(0, 1fr) auto 20px;
		}
		.pr-set,
		.pr-w {
			display: none;
		}
	}
	.pr-just .pr-row {
		opacity: 0.7;
	}
	.pr-just-label {
		font-size: var(--fs-sm);
		font-weight: 600;
	}
	.pr-ticks {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
		gap: 0 var(--sp-9);
	}
	@media (max-width: 760px) {
		.pr-ticks {
			grid-template-columns: 1fr;
		}
	}
	.pr-tick {
		display: flex;
		align-items: center;
		gap: var(--sp-5);
		min-height: 34px;
		cursor: pointer;
	}
	.pr-tick input {
		width: 18px;
		height: 18px;
		margin: 0;
		flex: none;
		accent-color: var(--accent);
	}
	.pr-tick input:checked + span {
		color: var(--muted);
		text-decoration: line-through;
	}
	.pr-note {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.pr-foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
		padding-top: var(--sp-3);
	}
	.pr-logged {
		display: inline-block;
		margin-inline-start: var(--sp-3);
		padding: 0 var(--sp-3);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		font-size: var(--fs-sm);
		font-weight: 600;
		color: var(--muted, inherit);
		white-space: nowrap;
		text-decoration: none;
	}
	@media (pointer: coarse) {
		.pr-tick {
			min-height: 44px;
		}
		.pr-tick input {
			width: 22px;
			height: 22px;
		}
	}
</style>
