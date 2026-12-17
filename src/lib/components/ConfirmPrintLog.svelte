<script lang="ts">
	import { untrack } from 'svelte';
	import { jobAction } from '#lib/client/api.ts';
	import {
		copiesOnlyPart,
		pieceRunGrams,
		plateRunGrams,
		progressGrams
	} from '#lib/domain/index.ts';
	import { parseGrams, partialPrefill, partialTicksOk } from '#lib/domain/logrun.ts';
	import type { PrinterJobView } from '#lib/printers/status.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import InfoTip from './InfoTip.svelte';
	import PartialParts from './PartialParts.svelte';

	/** "Confirm print log" for a finished printer job: pre-filled result, grams and hours. */
	let { job, ondone }: { job: PrinterJobView; ondone: () => Promise<void> | void } = $props();
	const ctx = getBuildCtx();

	const roundGrams = (g: number | null | undefined) =>
		g == null || !Number.isFinite(g) ? '' : String(Math.round(g * 100) / 100);
	// Prefilled once from the job; the user edits from there.
	const total = untrack(() =>
		plateRunGrams(ctx.view, job.plateNumber ?? 0, job.partSlugs ?? undefined)
	);
	const init = untrack(() => ({
		result: job.status === 'done' ? 'Success' : 'Failed',
		// A finished print used its plate's grams; one that stopped part-way only an estimate of them.
		grams: roundGrams(job.status === 'done' ? total : progressGrams(total, job.progress)),
		hours:
			// An unseen end: the finish time is when monitoring resumed, so the maker enters the hours.
			job.status !== 'unseen' && job.startedAt && job.finishedAt
				? String(
						Math.round(((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 3600000) * 10) /
							10
					)
				: ''
	}));
	let result = $state(init.result);
	let grams = $state(init.grams);
	let gramsTyped = $state(false);
	let hours = $state(init.hours);
	// Partial = "some parts of the plate printed OK": offered where those parts can be told apart (a
	// single-run plate with two or more parts).
	const plate = $derived(ctx.view.plates.find((p) => p.number === job.plateNumber));
	const targets = $derived(
		(job.partSlugs ?? plate?.parts ?? []).filter((s) => ctx.view.state[s] !== undefined)
	);
	// "3 of 9 pieces of Harness and Straps" for a job that carries only some pieces of its part.
	const pieceNote = $derived.by(() => {
		const part =
			job.partSlugs?.length === 1 && ctx.view.parts.find((p) => p.slug === job.partSlugs![0]);
		return part && job.comps?.length
			? `${job.comps.length} of ${part.components.length} pieces of ${part.name}`
			: '';
	});
	const splittable = $derived(
		!!plate && !plate.perPartRuns && plate.runs <= 1 && targets.length >= 2
	);
	const splitMode = $derived(result === 'Partial' && splittable);
	let ticked = $state<string[]>([]);
	let keptG = $state('');
	let lostG = $state('');
	let keptEdited = $state(false);
	let lostEdited = $state(false);
	// A finished job ran to 100%; a stopped one only as far as its last progress.
	const progressNow = $derived(job.status === 'done' ? 100 : (job.progress ?? 0));
	const splitPre = $derived(
		splitMode ? partialPrefill(ctx.view, targets, ticked, total, progressNow) : null
	);
	const keptShown = $derived(
		keptEdited ? keptG : splitPre?.keptGrams != null ? String(splitPre.keptGrams) : ''
	);
	const lostShown = $derived(
		lostEdited ? lostG : splitPre?.lostGrams != null ? String(splitPre.lostGrams) : ''
	);
	const keptParsed = $derived(parseGrams(keptShown));
	const lostParsed = $derived(parseGrams(lostShown));
	const keptInvalid = $derived(keptParsed !== null && Number.isNaN(keptParsed));
	const lostInvalid = $derived(lostParsed !== null && Number.isNaN(lostParsed));
	const ticksOk = $derived(partialTicksOk(targets, ticked));
	// A plate of nothing but copies (the tires): "How many tires in this print?", prefilled with what the
	// job holds (all that are left for a job linked by itself) and changeable before anything is ticked.
	const copies = $derived(
		job.plateNumber != null && (!job.partSlugs?.length || job.partSlugs.length === 1)
			? copiesOnlyPart(ctx.view, job.plateNumber)
			: null
	);
	let counted = $state('');
	let countEdited = $state(false);
	const jobCount = $derived(copies ? job.comps?.length || copies.left.length : 0);
	const countShown = $derived(countEdited ? counted : String(jobCount));
	const countNum = $derived(/^\d{1,3}$/.test(countShown.trim()) ? Number(countShown.trim()) : 0);
	const countOk = $derived(!!copies && countNum >= 1 && countNum <= copies.left.length);
	// Grams follow the number unless typed: the plate's weight by piece count.
	const gramsForCount = $derived.by(() => {
		if (!copies || !countOk) return init.grams;
		// the same figure the server stores: the plate's grams times the pieces' share by count
		const part = pieceRunGrams(
			ctx.view,
			job.plateNumber!,
			copies.slug,
			copies.left.slice(0, countNum)
		);
		return roundGrams(
			job.status === 'done' || part == null ? part : progressGrams(part, job.progress)
		);
	});
	const gramsShown = $derived(gramsTyped ? grams : gramsForCount);
	// The hint on the grams: for a split, until both Kept and Lost were typed (and while neither is
	// invalid); otherwise for a stopped job whose grams were estimated from its progress.
	const splitHint = $derived(
		splitMode &&
			!keptInvalid &&
			!lostInvalid &&
			!!splitPre &&
			(splitPre.keptGrams ?? splitPre.lostGrams) != null &&
			(!keptEdited || !lostEdited)
	);
	const estimateHint = $derived(!splitMode && job.status !== 'done' && init.grams !== '');
	let busy = $state(false);
	let err = $state('');

	async function run(fn: () => Promise<unknown>) {
		busy = true;
		err = '';
		try {
			await fn();
			await ctx.refresh();
			await ondone();
		} catch (e) {
			err = e instanceof Error ? e.message : 'That did not work.';
		}
		busy = false;
	}
	const gramsParsed = $derived(parseGrams(String(gramsShown)));
	const gramsInvalid = $derived(gramsParsed !== null && Number.isNaN(gramsParsed));
	let gramsEl: HTMLInputElement | undefined = $state();
	const log = () => {
		if (splitMode) {
			if (!ticksOk) return;
			if (keptInvalid || lostInvalid) {
				document.getElementById(keptInvalid ? `gk-${job.id}` : `gl-${job.id}`)?.focus();
				return;
			}
			return run(async () => {
				await jobAction(job.id, {
					action: 'confirm',
					result: 'Partial',
					split: {
						keptSlugs: targets.filter((s) => ticked.includes(s)),
						keptGrams: keptParsed,
						lostGrams: lostParsed
					},
					hours: hours === '' ? null : Number(hours)
				});
			});
		}
		if (gramsInvalid) {
			gramsEl?.focus();
			return;
		}
		if (copies && !countOk) return;
		return run(async () => {
			await jobAction(job.id, {
				action: 'confirm',
				result: result as 'Success' | 'Failed' | 'Partial',
				...(copies ? { count: countNum } : {}),
				grams: gramsParsed,
				hours: hours === '' ? null : Number(hours)
			});
		});
	};
</script>

<section class="cpl" id="confirm-log-{job.id}" tabindex="-1" data-testid="confirm-print-log">
	<header class="cpl-head">
		<h3>Confirm print log</h3>
		{#if ctx.canEdit && (splitHint || estimateHint)}
			<InfoTip label="About these grams">
				{#if splitHint}
					<p>
						Kept is the ticked parts' full weight; Lost is the others' share at {Math.round(
							progressNow
						)}% progress. Edit if different.
					</p>
				{:else}
					<p>
						Estimated from {Math.round(job.progress ?? 0)}% progress; edit if different.
					</p>
				{/if}
			</InfoTip>
		{/if}
	</header>
	<p class="cpl-line">
		Plate {job.plateNumber}{#if pieceNote}
			({pieceNote}){/if}
		<span
			class="ds-state {job.status === 'done'
				? 'ds-state--ok'
				: job.status === 'failed'
					? 'ds-state--bad'
					: 'ds-state--warn'}"
			>{job.status === 'done'
				? 'finished'
				: job.status === 'failed'
					? 'failed'
					: job.status === 'unseen'
						? 'ended (end not seen)'
						: 'was stopped'}</span
		>
		on {job.printerName}
		<span class="cpl-file">{job.fileName}</span>
	</p>
	{#if ctx.canEdit}
		<div class="cpl-fields">
			<label class="field"
				>Result
				<select bind:value={result} data-testid="confirm-result">
					<option>Success</option><option>Failed</option
					>{#if splittable || result === 'Partial'}<option>Partial</option>{/if}
				</select>
			</label>
			{#if copies}
				<label class="field"
					>How many {copies.name.toLowerCase()} in this print? (of {copies.left.length} left)
					<input
						type="text"
						inputmode="numeric"
						autocomplete="off"
						aria-invalid={!countOk}
						value={countShown}
						oninput={(e) => {
							counted = e.currentTarget.value;
							countEdited = true;
						}}
						data-testid="confirm-count"
					/>
					{#if !countOk}<small class="cpl-err" role="alert"
							>Enter a number from 1 to {copies.left.length}.</small
						>{/if}
				</label>
			{/if}
			{#if !splitMode}
				<label class="field"
					>Grams
					<input
						type="text"
						inputmode="decimal"
						autocomplete="off"
						aria-invalid={gramsInvalid}
						bind:this={gramsEl}
						value={gramsShown}
						oninput={(e) => {
							grams = e.currentTarget.value;
							gramsTyped = true;
						}}
						placeholder={job.status === 'done' ? 'g' : 'optional'}
						data-testid="confirm-grams"
					/>
					{#if gramsInvalid}<small class="cpl-err" role="alert"
							>Enter the grams as a number, 0 or more (for example 162.5).</small
						>{/if}
				</label>
			{/if}
			<label class="field"
				>Hours
				<input type="number" min="0" step="0.1" inputmode="decimal" bind:value={hours} />
			</label>
		</div>
		{#if splitMode}
			<PartialParts
				bind:ticked
				parts={targets.map((s) => ({
					slug: s,
					name: ctx.view.parts.find((p) => p.slug === s)?.name ?? s
				}))}
			/>
			<div class="cpl-fields cpl-pair">
				<label class="field"
					>Kept (g)
					<input
						id="gk-{job.id}"
						type="text"
						inputmode="decimal"
						autocomplete="off"
						placeholder="g"
						aria-invalid={keptInvalid}
						value={keptShown}
						oninput={(e) => {
							keptG = e.currentTarget.value;
							keptEdited = true;
						}}
						data-testid="confirm-grams-kept"
					/>
				</label>
				<label class="field"
					>Lost (g)
					<input
						id="gl-{job.id}"
						type="text"
						inputmode="decimal"
						autocomplete="off"
						placeholder="g"
						aria-invalid={lostInvalid}
						value={lostShown}
						oninput={(e) => {
							lostG = e.currentTarget.value;
							lostEdited = true;
						}}
						data-testid="confirm-grams-lost"
					/>
				</label>
			</div>
			{#if keptInvalid || lostInvalid}<small class="cpl-err" role="alert"
					>Enter the grams as a number, 0 or more (for example 162.5).</small
				>{/if}
		{/if}
		<div class="cpl-acts">
			<button
				class="btn primary"
				type="button"
				disabled={busy || (splitMode && !ticksOk) || (!!copies && !countOk)}
				data-testid="confirm-log"
				onclick={log}>Log print</button
			>
			<button
				class="btn"
				type="button"
				disabled={busy}
				data-testid="confirm-dismiss"
				onclick={() => run(() => jobAction(job.id, { action: 'dismiss' }))}
				>{job.status === 'done' ? 'Dismiss' : 'Don’t log'}</button
			>
		</div>
		{#if err}<div class="error" role="alert" style="white-space:normal">{err}</div>{/if}
	{/if}
</section>

<style>
	/* A flat block under a hairline: no box, no coloured edge; the state is said by a word. */
	.cpl {
		display: grid;
		gap: var(--sp-4);
		border-top: 1px solid var(--line);
		padding: var(--sp-5) 0 var(--sp-2);
		margin-bottom: var(--sp-5);
		font-size: var(--fs-md);
	}
	.cpl-head {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.cpl-head h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.cpl-line {
		margin: 0;
	}
	.cpl-file {
		font-family: var(--f-mono);
		font-size: var(--fs-xs);
		overflow-wrap: anywhere;
	}
	.cpl-fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(6.5rem, 1fr));
		max-width: 44rem;
		gap: var(--sp-5);
	}
	.cpl-fields :is(select, input) {
		min-width: 0;
	}
	.cpl-pair {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		max-width: 30rem;
	}
	.cpl-err {
		color: var(--bad);
		font-size: var(--fs-sm);
	}
	.cpl-acts {
		display: flex;
		gap: var(--sp-4);
		flex-wrap: wrap;
	}
</style>
