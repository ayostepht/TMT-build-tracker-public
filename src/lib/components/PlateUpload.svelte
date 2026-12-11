<script lang="ts">
	import {
		applyPlateUpload,
		discardPlateUpload,
		uploadThreeMf,
		uploadThumbnailUrl,
		type UploadResult
	} from '#lib/client/api.ts';
	import { untrack } from 'svelte';
	import { withStartedConfirm } from '#lib/client/plate-guard.ts';
	import AskDialog from './AskDialog.svelte';
	import { createAsk } from '#lib/client/ask.svelte.ts';
	import { objectKey } from '#lib/domain/plates-match.ts';
	import {
		checkUploadPieces,
		filePlatePieces,
		keepPlatePieces,
		matchedPlates,
		matchFilePlates,
		platesText,
		prefillPieces,
		splitCandidates,
		type MappedObject
	} from '#lib/domain/upload-pieces.ts';
	import { customMapProblems, soleCustomPart } from '#lib/domain/custom-map.ts';
	import { planPlateParts, type PlatePartsPlan } from '#lib/domain/twins.ts';
	import { inactiveSlugs, resolveChoices } from '#lib/domain/variants.ts';
	import { fmt, fmtH } from '#lib/domain/index.ts';
	import { defaultFigurePrinter, fmtHMin } from '#lib/domain/printer-figures.ts';
	import { catalogPrinter } from '#lib/printers/catalog.ts';
	import { startedSummary } from '#lib/domain/started.ts';
	import { coverageText, uploadCoverage, type PlateUse } from '#lib/domain/upload-coverage.ts';
	import type { BuildView, PartDef } from '#lib/domain/types.ts';

	/**
	 * Upload a slicer 3MF and organize this build's plates from it: pick a file,
	 * wait for the parse, check the suggested object → part mapping, then apply.
	 */
	let {
		view,
		blocked = null,
		onclose,
		ondone,
		initialFile = null,
		oninitial
	}: {
		view: BuildView;
		/** A live printer job blocks renumbering the plates: the reason. */
		blocked?: string | null;
		onclose: () => void;
		ondone: (msg: string) => void;
		/** A file already chosen elsewhere (the kit drop zone); uploaded right away. */
		initialFile?: File | null;
		/** Called once `initialFile` was taken, so the owner can clear it. */
		oninitial?: () => void;
	} = $props();

	const asking = createAsk();

	type Phase = 'pick' | 'uploading' | 'review' | 'applying';
	let phase = $state<Phase>('pick');
	let fileName = $state('');
	let progress = $state(0);
	/** 0..1 while a file over the server's limit is read on this device first; null when it is not. */
	let reading = $state<number | null>(null);
	let error = $state<string | null>(null);
	let up = $state<UploadResult | null>(null);
	let mapping = $state<Record<string, string | null>>({});
	let filamentMap = $state<Record<string, string | null>>({});
	let accept = $state<Record<string, boolean>>({});
	let drag = $state(false);
	/** What to do with the file: take its plates as sliced, or learn per-part data and keep my plates. */
	let outcome = $state<'plates' | 'template' | 'printer'>('plates');
	let arrangeNow = $state(false);
	/** "Times for another printer": the printer the maker picked (empty = the suggestion), and the same-model box. */
	let pickedPrinter = $state('');
	let alsoSame = $state(false);
	// Only a change that renumbers the plates is blocked; learning a print template alone is not.
	const locked = $derived(blocked && (outcome === 'plates' || arrangeNow) ? blocked : null);
	/** Object keys the user keeps to the one mapped part instead of all its twins. */
	let single = $state<Record<string, boolean>>({});
	/** Taking the file's plates is the usual choice for every file, whatever the build already has. */
	const DEFAULT_OUTCOME = 'plates' as const;

	const sections = $derived.by(() => {
		const out: { section: string; parts: PartDef[] }[] = [];
		for (const p of view.allParts) {
			let g = out.find((x) => x.section === p.section);
			if (!g) out.push((g = { section: p.section, parts: [] }));
			g.parts.push(p);
		}
		return out;
	});
	/** Applying renumbers the plates: "Use these plates", or the template with "Re-arrange now". */
	const renumbers = $derived(outcome === 'plates' || arrangeNow);
	const attachedRuns = $derived(
		renumbers ? view.runs.filter((r) => r.plateNumber != null).length : 0
	);
	// The same "started" the server's `build-started` 409 uses (BuildView.started); a live printer job
	// shows the block below instead, so the two notes never stack.
	const startedWarn = $derived(view.started.started && renumbers && !blocked);
	const startedSum = $derived(startedSummary(view.started));
	const groupName = (k: string) => view.variantGroups.find((g) => g.key === k)?.name ?? k;
	const optionName = (g: string, o: string) =>
		view.variantGroups.find((x) => x.key === g)?.options.find((x) => x.key === o)?.name ?? o;
	const variantChanges = $derived(
		outcome !== 'plates'
			? []
			: Object.entries(up?.suggestions.variantChoices ?? {}).filter(
					([g, o]) => view.variantChoices[g] !== o
				)
	);
	const measured = $derived(
		up ? up.summary.plates.filter((p) => (p.exact?.length ?? 0) > 0).length : 0
	);

	/** Parts that are active once the accepted option changes are applied (plates mode). */
	const inactiveNow = $derived.by(() => {
		const choices = { ...view.variantChoices };
		if (outcome === 'plates') for (const [g, o] of variantChanges) if (accept[g]) choices[g] = o;
		return inactiveSlugs(view.variantGroups, resolveChoices(view.variantGroups, choices));
	});
	/** The build's custom parts: they are not in `allParts` (the template's parts) and get their own group below. */
	const customParts = $derived(view.parts.filter((p) => p.custom));
	const customNames = $derived(new Map(customParts.map((p) => [p.slug, p.name])));
	const findPart = (slug: string) =>
		view.allParts.find((p) => p.slug === slug) ?? customParts.find((p) => p.slug === slug);
	const partName = (slug: string) => findPart(slug)?.name ?? slug;
	const roleLabel = (slug: string) => {
		const r = findPart(slug)?.role ?? '';
		return r ? r.charAt(0).toUpperCase() + r.slice(1) : '';
	};
	/** "3DTMT O WHEEL RIM REV B.STEP" -> "Wheel Rim" */
	const shortName = (n: string) =>
		n
			.replace(/\.(step|stp|stl|3mf|obj)$/i, '')
			.replace(/_/g, ' ')
			.replace(/\brev\.?\s*\w+/gi, ' ')
			.split(/\s+/)
			.filter((w) => w && !/^(3dtmt|tmt3d|mg|kit)$/i.test(w) && !/^[a-z]\d?$/i.test(w))
			.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
			.join(' ');
	const planFor = (
		pl: { index: number; objects: { id: string }[]; runsHint: number },
		singles: Record<string, boolean>
	): PlatePartsPlan =>
		planPlateParts({
			plateIndex: pl.index,
			objects: pl.objects,
			mapping,
			single: singles,
			groups: up?.suggestions.twinGroups ?? [],
			isActive: (s) => !inactiveNow.has(s),
			runsHint: pl.runsHint
		});
	/** The twin assignment of a plate as shown: parts with their color and runs each. */
	const twinText = (plan: PlatePartsPlan) =>
		plan.parts.map((s) => `${partName(s)} (${roleLabel(s)}) ×${plan.runs}`).join(' and ');
	const objectTotal = $derived(
		up ? up.summary.plates.reduce((a, p) => a + p.objects.length, 0) : 0
	);
	/** What "Use these plates" keeps of the file: plates with no matched part are skipped, plates of unused options are left out. */
	const plateUse = (pl: {
		index: number;
		objects: { id: string }[];
		runsHint: number;
	}): PlateUse => {
		const parts = planFor(pl, single).parts;
		if (!parts.length) return 'skipped';
		return parts.every((s) => inactiveNow.has(s)) ? 'hidden' : 'used';
	};
	/**
	 * Plate number → why the plates cannot be applied: a plate that mixes a custom part with other parts, or a
	 * custom part taken by two plates (see `custom-map.ts`; the server checks the same rules).
	 */
	const customProblems = $derived(
		up
			? customMapProblems(
					up.summary.plates
						.map((pl) => ({ index: pl.index, parts: planFor(pl, single).parts }))
						.filter((x) => x.parts.length),
					customNames
				)
			: new Map<number, string>()
	);
	/** "Use these plates" with only custom parts mapped would remove the kit's plates: the server refuses it. */
	const onlyCustom = $derived.by(() => {
		if (!up || outcome !== 'plates' || !view.plates.some((p) => !p.source.startsWith('custom:')))
			return false;
		const used = up.summary.plates
			.map((pl) => planFor(pl, single).parts)
			.filter((parts) => parts.length);
		return used.length > 0 && used.every((parts) => !!soleCustomPart(parts, customNames));
	});
	// ---- pieces of a part on several plates (see `upload-pieces.ts`; the server checks the same rules)
	// "Use these plates" offers them for the plates it will create. "Keep my plates" offers them for the maker's
	// own plates that a file plate stands for, and records only what the maker confirms.
	/** "Keep my plates" without "Re-arrange now": the plates stay, so pieces can be recorded on them. */
	const keepOn = $derived(!!up && outcome === 'template' && !arrangeNow);
	/** The plates "Use these plates" will create from kit parts, as the pieces rules see them. */
	const pieceRows = $derived(
		up && outcome === 'plates'
			? up.summary.plates
					.map((pl) => ({ pl, plan: planFor(pl, single) }))
					.filter(({ plan }) => plan.parts.length > 0)
					.filter(({ plan }) => !soleCustomPart(plan.parts, customNames))
					.map(({ pl, plan }) => ({
						number: pl.index,
						parts: plan.parts,
						runs: plan.runs,
						perPartRuns: plan.perPartRuns
					}))
			: []
	);
	/** The file plates "Keep my plates" would match to the build's own plates (the same rule as the server's). */
	const keepRows = $derived(
		up && keepOn
			? up.summary.plates
					.map((pl) => ({ pl, plan: planFor(pl, single) }))
					.filter(({ plan }) => plan.parts.length > 0)
					.filter(({ plan }) => !soleCustomPart(plan.parts, customNames))
					.map(({ pl, plan }) => ({
						number: pl.index,
						parts: plan.parts,
						runs: plan.runs,
						perPartRuns: plan.perPartRuns
					}))
			: []
	);
	const keepPieces = $derived(
		keepOn
			? keepPlatePieces(
					view,
					matchedPlates(view.plates, keepRows),
					new Set((view.liveJobPlates ?? []).flatMap((j) => j.slugs))
				)
			: { offered: [], notes: [] }
	);
	/** The build's plates as the pieces rules see them (what "Keep my plates" checks a list against). */
	const ownRows = $derived(
		view.plates.map((p) => ({
			number: p.number,
			parts: p.parts,
			runs: p.runs,
			perPartRuns: p.perPartRuns
		}))
	);
	const pieceCands = $derived(
		outcome === 'plates'
			? splitCandidates(view.allParts, pieceRows)
			: keepPieces.offered.map((o) => ({ slug: o.slug, plates: o.plates }))
	);
	const pieceGuess = $derived.by(() => {
		const objects: MappedObject[] = [];
		for (const pl of up?.summary.plates ?? [])
			for (const o of pl.objects) {
				const slug = mapping[objectKey(pl.index, o.id)];
				if (slug) objects.push({ plate: pl.index, name: o.name, count: o.count, slug });
			}
		const guess = prefillPieces(
			outcome === 'plates' ? view.allParts : view.parts,
			pieceCands,
			objects
		);
		// a part that is already split keeps its recorded split in the picker, not the guess from the names
		for (const o of keepPieces.offered)
			if (o.current)
				for (const [n, list] of Object.entries(o.current)) (guess[+n] ??= {})[o.slug] = list;
		return guess;
	});
	/** The maker's own ticks per part, valid for the plates they were made for (`key`); otherwise the guess stands. */
	let pieceEdits = $state<Record<string, { key: string; by: Record<number, number[]> }>>({});
	/** "Keep my plates": the parts the maker confirmed ("Record these pieces"), by the plates they confirmed for. */
	let pieceConfirm = $state<Record<string, string>>({});
	const candKey = (plates: number[]) => plates.join(',');
	const piecesOn = (slug: string, plate: number): number[] => {
		const c = pieceCands.find((x) => x.slug === slug);
		const e = pieceEdits[slug];
		if (c && e && e.key === candKey(c.plates)) return e.by[plate] ?? [];
		return pieceGuess[plate]?.[slug] ?? [];
	};
	const pieceProposal = $derived.by(() => {
		const out: Record<number, Record<string, number[]>> = {};
		for (const c of pieceCands)
			for (const n of c.plates) (out[n] ??= {})[c.slug] = piecesOn(c.slug, n);
		return out;
	});
	const pieceCheck = $derived(
		up && outcome === 'plates'
			? checkUploadPieces(view.allParts, pieceRows, pieceProposal)
			: { ok: true, messages: [] as string[], assignment: {} }
	);
	/** "Keep my plates": each offered part checked on its own (an incomplete one never blocks Apply, it is just not sent). */
	const keepChecks = $derived.by(() => {
		const out: Record<string, ReturnType<typeof checkUploadPieces>> = {};
		for (const c of keepOn ? pieceCands : []) {
			const only: Record<number, Record<string, number[]>> = {};
			for (const n of c.plates) only[n] = { [c.slug]: piecesOn(c.slug, n) };
			out[c.slug] = checkUploadPieces(
				view.parts.filter((p) => p.slug === c.slug),
				ownRows,
				only
			);
		}
		return out;
	});
	const keepConfirmed = (slug: string) => {
		const c = pieceCands.find((x) => x.slug === slug);
		return !!c && pieceConfirm[slug] === candKey(c.plates) && !!keepChecks[slug]?.ok;
	};
	/** What goes in the body: only the parts the maker confirmed, and only complete lists. Null when none. */
	const keepSend = $derived.by(() => {
		const out: Record<number, Record<string, number[]>> = {};
		let any = false;
		for (const o of keepPieces.offered) {
			if (!keepConfirmed(o.slug)) continue;
			any = true;
			for (const [n, per] of Object.entries(keepChecks[o.slug].assignment))
				(out[+n] ??= {})[o.slug] = per[o.slug];
		}
		return any ? out : null;
	});
	/** The recorded split of a part, shown as such until the maker changes a tick. */
	const isCurrent = (slug: string) => {
		const c = pieceCands.find((x) => x.slug === slug);
		const o = keepPieces.offered.find((x) => x.slug === slug);
		return !!o?.current && !(c && pieceEdits[slug]?.key === candKey(c.plates));
	};
	function togglePiece(slug: string, plate: number, piece: number, on: boolean) {
		const c = pieceCands.find((x) => x.slug === slug);
		if (!c) return;
		const by: Record<number, number[]> = Object.fromEntries(
			c.plates.map((n) => [n, [...piecesOn(slug, n)]])
		);
		const rest = by[plate].filter((i) => i !== piece);
		by[plate] = on ? [...rest, piece].sort((a, b) => a - b) : rest;
		pieceEdits[slug] = { key: candKey(c.plates), by };
		// a changed list has to be confirmed again
		delete pieceConfirm[slug];
	}
	function confirmPieces(slug: string, on: boolean) {
		const c = pieceCands.find((x) => x.slug === slug);
		if (on && c) pieceConfirm[slug] = candKey(c.plates);
		else delete pieceConfirm[slug];
	}
	/** The other plate that carries a piece, for the hint beside its tick box. */
	const pieceElsewhere = (slug: string, plate: number, piece: number) =>
		pieceCands
			.find((x) => x.slug === slug)
			?.plates.filter((n) => n !== plate && piecesOn(slug, n).includes(piece)) ?? [];
	// ---- "Times for another printer": which file plate stands for which of the build's plates (see `matchFilePlates`)
	const workspacePrinters = $derived(view.planPrinters ?? []);
	const figureRows = $derived(
		up && outcome === 'printer'
			? up.summary.plates
					.map((pl) => ({ pl, plan: planFor(pl, single) }))
					.filter(({ plan }) => plan.parts.length > 0)
					.map(({ pl, plan }) => ({
						number: pl.index,
						parts: plan.parts,
						runs: plan.runs,
						perPartRuns: plan.perPartRuns,
						partPieces: filePlatePieces(
							view.parts,
							pl.objects.flatMap((o) => {
								const slug = mapping[objectKey(pl.index, o.id)];
								return slug ? [{ slug, name: o.name }] : [];
							})
						)
					}))
			: []
	);
	const figureMatch = $derived(matchFilePlates(figureRows, view.plates));
	/** One line per file plate: where it goes, or that it is ignored. */
	const figureList = $derived(
		(up?.summary.plates ?? []).map((pl) => {
			const to = figureMatch.get(pl.index);
			const has = !!(pl.estSeconds || pl.grams);
			return {
				file: pl.index,
				to: to !== undefined && has ? to : null,
				seconds: pl.estSeconds,
				has
			};
		})
	);
	const figureCount = $derived(figureList.filter((f) => f.to !== null).length);
	const printerChoice = $derived(
		pickedPrinter && workspacePrinters.some((p) => p.id === pickedPrinter)
			? pickedPrinter
			: (defaultFigurePrinter(
					workspacePrinters,
					view.plates.filter((p) => [...figureMatch.values()].includes(p.number)),
					up?.summary.printer ?? null,
					(id) => catalogPrinter(id)?.model ?? null
				) ??
					workspacePrinters[0]?.id ??
					'')
	);
	const chosenPrinter = $derived(workspacePrinters.find((p) => p.id === printerChoice));
	const sameModel = $derived(
		chosenPrinter?.catalogId
			? workspacePrinters.filter(
					(p) => p.id !== chosenPrinter.id && p.catalogId === chosenPrinter.catalogId
				)
			: []
	);
	const sameModelName = $derived(
		catalogPrinter(chosenPrinter?.catalogId)?.model ?? chosenPrinter?.name ?? ''
	);
	const coverage = $derived(
		up && outcome === 'plates' && up.summary.sliced
			? uploadCoverage(
					up.summary.plates.map((pl) => ({
						index: pl.index,
						estSeconds: pl.estSeconds,
						use: plateUse(pl),
						custom: !!soleCustomPart(planFor(pl, single).parts, customNames)
					}))
				)
			: null
	);
	const mappedTotal = $derived(
		up
			? up.summary.plates.reduce(
					(a, p) => a + p.objects.filter((o) => mapping[objectKey(p.index, o.id)]).length,
					0
				)
			: 0
	);

	async function pick(file: File | null | undefined) {
		if (!file) return;
		error = null;
		fileName = file.name;
		progress = 0;
		phase = 'uploading';
		reading = null;
		try {
			up = await uploadThreeMf(
				view.build.id,
				file,
				(f) => (progress = f),
				(f) => (reading = f)
			);
			mapping = { ...up.suggestions.mapping };
			filamentMap = { ...up.suggestions.filamentMap };
			outcome = DEFAULT_OUTCOME;
			arrangeNow = false;
			pickedPrinter = '';
			alsoSame = false;
			single = {};
			pieceEdits = {};
			pieceConfirm = {};
			accept = Object.fromEntries(variantChanges.map(([g]) => [g, true]));
			phase = 'review';
		} catch (e) {
			error = e instanceof Error ? e.message : 'The upload failed.';
			phase = 'pick';
		}
	}

	$effect(() => {
		const f = initialFile;
		if (f && untrack(() => phase) === 'pick') {
			oninitial?.();
			untrack(() => void pick(f));
		}
	});

	const badge = (key: string) => {
		const m = up?.suggestions.matches[key];
		if (!mapping[key]) return { cls: 'ds-badge--warn', text: 'No match' };
		if (mapping[key] !== m?.slug) return { cls: 'ds-badge--accent', text: 'Your pick' };
		return m.confidence >= 0.8
			? { cls: 'ds-badge--ok', text: 'Match' }
			: { cls: 'ds-badge--warn', text: 'Check' };
	};

	async function apply() {
		if (!up) return;
		const u = up;
		phase = 'applying';
		error = null;
		try {
			if (outcome === 'printer') {
				// figures only: plates never change, so there is nothing to confirm
				const r = await applyPlateUpload(view.build.id, u.uploadId, {
					mapping,
					filamentMap,
					mode: 'printer',
					printerId: printerChoice,
					alsoSameModel: alsoSame && sameModel.length > 0,
					single
				});
				const f = r.printerFigures;
				const left = f?.unmatched.length ?? 0;
				ondone(
					`Times for ${f?.printer ?? 'the printer'}${f?.also.length ? ` and ${f.also.join(', ')}` : ''} added from ${fileName}: ${r.plates} plate${r.plates === 1 ? '' : 's'}${left ? `, ${left} not one of your plates (ignored)` : ''}. Your plates are unchanged.`
				);
				return;
			}
			// A started build asks once (renumbering, plate logs converted, parts printing by hand); a live
			// printer job refuses the change.
			const res = await withStartedConfirm(
				asking,
				(confirm) =>
					applyPlateUpload(view.build.id, u.uploadId, {
						mapping,
						filamentMap,
						variantChoices: Object.fromEntries(variantChanges.filter(([g]) => accept[g])),
						convertRuns: confirm,
						confirm,
						mode: outcome,
						arrange: outcome === 'template' && arrangeNow,
						single,
						...(outcome === 'plates'
							? { partPieces: pieceCheck.ok ? pieceCheck.assignment : {} }
							: keepOn && keepSend
								? { partPieces: keepSend }
								: {})
					}),
				{ title: 'Change the plates', confirmLabel: 'Change plates' }
			);
			if (!res.done) {
				if (res.refused) error = res.refused;
				phase = 'review';
				return;
			}
			const r = res.value;
			const twinNote = r.twinPlates.length
				? ` Shared source objects were split between their parts on plate${r.twinPlates.length === 1 ? '' : 's'} ${r.twinPlates.map((t) => t.plate).join(', ')}.`
				: '';
			const customNote = r.customPlates
				? ` ${r.customPlates} custom part${r.customPlates === 1 ? '' : 's'} ${r.mode === 'template' ? 'updated' : 'on their file plate numbers'}.`
				: '';
			const own = r.ownFigurePlates ?? 0;
			const ownNote = own
				? ` ${own} of your plate${own === 1 ? '' : 's'} now ${own === 1 ? 'shows' : 'show'} the time and grams of ${own === 1 ? 'its' : 'their'} own file plate.`
				: '';
			const piecesNote = r.pieceParts
				? ` Pieces recorded for ${r.pieceParts} part${r.pieceParts === 1 ? '' : 's'}.`
				: '';
			const warnNote = r.warnings.length ? ` Check: ${r.warnings.join(' ')}` : '';
			const lostNote = coverage?.lossy ? ` ${coverageText(coverage, true)}` : '';
			ondone(
				(r.mode === 'template'
					? `Print template learned from ${fileName}: print time and grams for ${r.learned} part${r.learned === 1 ? '' : 's'}${r.arranged ? '; plates re-arranged with it' : '; your plates are unchanged'}.`
					: `Plates organized from ${fileName}: ${r.plates} plate${r.plates === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} without mapped parts skipped` : ''}.`) +
					twinNote +
					customNote +
					ownNote +
					piecesNote +
					warnNote +
					lostNote
			);
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not apply the plates.';
			phase = 'review';
		}
	}

	async function cancel() {
		if (up && phase === 'review') {
			try {
				await discardPlateUpload(view.build.id, up.uploadId);
			} catch {
				/* the server clears stale uploads on the next one */
			}
		}
		onclose();
	}
	/** Escape in the sheet: the same as Cancel, except while the plates are being applied. */
	export function close() {
		if (phase !== 'applying') void cancel();
	}
</script>

<AskDialog ask={asking} />
<section class="upload" aria-label="Upload a 3MF">
	<div class="up-head">
		<h2>Upload my sliced 3MF</h2>
		<button class="btn sm" type="button" onclick={cancel} disabled={phase === 'applying'}
			>Cancel</button
		>
	</div>

	{#if error}<div class="error" role="alert">{error}</div>{/if}

	{#if phase === 'pick' || phase === 'uploading'}
		<p class="muted">
			Choose the 3MF project from Bambu Studio, OrcaSlicer, Elegoo Slicer or similar. Your plates,
			print times and grams per filament are read from it; the file itself is not kept. A file that
			is only saved, not sliced, has plates and objects but no times or grams. A big sliced file (a
			project with G-code for every plate) is read on this device first, and only the small part the
			site needs is sent.
		</p>
		{#if phase === 'pick'}
			<label
				class="drop"
				class:drag
				ondragover={(e) => {
					e.preventDefault();
					drag = true;
				}}
				ondragleave={() => (drag = false)}
				ondrop={(e) => {
					e.preventDefault();
					drag = false;
					pick(e.dataTransfer?.files?.[0]);
				}}
			>
				<input
					type="file"
					accept=".3mf,model/3mf"
					data-testid="3mf-file"
					onchange={(e) => pick(e.currentTarget.files?.[0])}
				/>
				<span>Choose a .3mf file, or drop it here</span>
			</label>
		{:else}
			<div class="progress" role="status">
				{#if reading !== null && reading < 1}
					<div class="up-bar"><span style="width:{Math.round(reading * 100)}%"></span></div>
					<span class="meta" data-testid="reading-local"
						>Reading {fileName} on this device… {Math.round(reading * 100)}%</span
					>
				{:else}
					<div class="up-bar"><span style="width:{Math.round(progress * 100)}%"></span></div>
					<span class="meta"
						>{progress < 1
							? `Uploading ${fileName}… ${Math.round(progress * 100)}%`
							: `Reading ${fileName}…`}</span
					>
				{/if}
			</div>
		{/if}
	{:else if up}
		{@const s = up.summary}
		<p class="meta sum">
			<b>{fileName}</b>
			· {s.kind === 'project' ? 'slicer project' : 'plain 3MF (objects only)'}
			{#if s.app}· {s.app}{/if}
			{#if s.printer}· {s.printer}{/if}
			{#if s.nozzle}· {s.nozzle} mm nozzle{/if}
			· {s.sliced ? 'sliced' : 'not sliced'}
		</p>
		{#if !s.sliced}
			<p class="note">
				This file is not sliced, so it carries no print times or grams. Plates, names and objects
				are imported; slice it and upload again (or type the slicer grams on each plate) for
				estimates.
			</p>
		{/if}
		{#each s.warnings as w (w)}<p class="note">{w}</p>{/each}

		<h3>What should this file do?</h3>
		<div class="outcome" role="radiogroup" aria-label="What this file is used for">
			<label class="ds-card ds-card--compact opt" class:on={outcome === 'plates'}>
				<input
					type="radio"
					name="outcome"
					value="plates"
					bind:group={outcome}
					data-testid="outcome-plates"
				/>
				<span>
					<span class="opt-title"
						><b>Use these plates</b><span class="ds-badge ds-badge--sm ds-badge--accent"
							>Usual choice</span
						></span
					>
					<span class="meta"
						>Replace this build's plates with the plates in your file, exactly as sliced, with their
						times and grams.</span
					>
				</span>
			</label>
			<label
				class="ds-card ds-card--compact opt"
				class:on={outcome === 'template'}
				class:off={!s.sliced}
			>
				<input
					type="radio"
					name="outcome"
					value="template"
					bind:group={outcome}
					disabled={!s.sliced}
					data-testid="outcome-template"
				/>
				<span>
					<span class="opt-title"><b>Keep my plates, only learn times and grams</b></span>
					<span class="meta"
						>Your plates stay as they are. Print times, grams, orientations and supports are read
						from your file for every part and kept as your print template.{#if !s.sliced}
							Needs a sliced file.{/if}</span
					>
				</span>
			</label>
			{#if workspacePrinters.length}
				<label
					class="ds-card ds-card--compact opt"
					class:on={outcome === 'printer'}
					class:off={!s.sliced}
				>
					<input
						type="radio"
						name="outcome"
						value="printer"
						bind:group={outcome}
						disabled={!s.sliced}
						data-testid="outcome-printer"
					/>
					<span>
						<span class="opt-title"><b>Times for another printer</b></span>
						<span class="meta"
							>This file was sliced for a different printer. Its plates that are the same as yours
							give their print time and grams for that printer. Your plates stay as they are.{#if !s.sliced}
								Needs a sliced file.{/if}</span
						>
					</span>
				</label>
			{/if}
		</div>
		{#if outcome === 'printer'}
			<div class="fig" data-testid="printer-outcome">
				<label class="fig-pick"
					>Sliced for
					<select
						value={printerChoice}
						onchange={(e) => (pickedPrinter = e.currentTarget.value)}
						data-testid="printer-pick"
						aria-label="Printer this file was sliced for"
					>
						{#each workspacePrinters as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
				</label>
				<ul class="fig-list" data-testid="figure-list">
					{#each figureList as f (f.file)}
						<li class:fig-no={f.to === null} data-testid="figure-line">
							{#if f.to !== null}
								File plate {f.file} → your Plate {f.to}{f.seconds ? ` (${fmtHMin(f.seconds)})` : ''}
							{:else if f.has}
								File plate {f.file}: not one of your plates (ignored)
							{:else}
								File plate {f.file}: no time or grams (ignored)
							{/if}
						</li>
					{/each}
				</ul>
				{#if sameModel.length}
					<label class="chk">
						<input type="checkbox" bind:checked={alsoSame} data-testid="also-same-model" />
						Also use for other {sameModelName} printers ({sameModel.map((p) => p.name).join(', ')})
					</label>
				{/if}
				{#if !figureCount}
					<p class="blocked" role="alert" data-testid="printer-none">
						None of the file's plates is one of your plates. Check the part matches below, or slice
						the same plates for that printer.
					</p>
				{/if}
			</div>
		{/if}
		{#if outcome === 'template'}
			<p class="meta" data-testid="template-note">
				{measured
					? `Per-object time and grams were measured from the G-code of ${measured} plate${measured === 1 ? '' : 's'}; the others are shared by part volume.`
					: "Each plate's time and grams are shared among its parts by part volume."}
				Orientations and painted supports stay as in the kit; parts are only turned flat on the bed.
			</p>
			{#if view.printer}
				<label class="chk">
					<input type="checkbox" bind:checked={arrangeNow} data-testid="arrange-now" />
					Re-arrange my plates for {view.printer.name} now, using this data
				</label>
			{/if}
		{/if}

		{#if s.filaments.length}
			<h3>Filaments</h3>
			<div class="fil-map">
				{#each s.filaments as f (f.index)}
					<label class="fil">
						<span class="swatch" style="background:{f.color ?? 'transparent'}"></span>
						<span class="fl">#{f.index} {f.type}{f.name ? ` · ${f.name}` : ''}</span>
						<select
							bind:value={filamentMap[String(f.index)]}
							aria-label="Build filament for #{f.index}"
						>
							<option value={null}>Not tracked</option>
							{#each view.filaments as r (r.key)}
								<option value={r.key}>{r.name} ({r.material})</option>
							{/each}
						</select>
					</label>
				{/each}
			</div>
		{/if}

		{#if variantChanges.length}
			<h3>Options this file suggests</h3>
			<div class="variants">
				{#each variantChanges as [g, o] (g)}
					<label class="chk">
						<input type="checkbox" bind:checked={accept[g]} />
						Switch <b>{groupName(g)}</b> to <b>{optionName(g, o)}</b>
						<span class="meta">(now {optionName(g, view.variantChoices[g])})</span>
					</label>
				{/each}
			</div>
		{/if}

		<h3>Plates in the file ({s.plates.length})</h3>
		<p class="meta">
			{mappedTotal} of {objectTotal} objects matched to parts. Objects left on “No match” are ignored;
			plates with no matched part are skipped.
		</p>
		{#if coverage?.lossy}
			<p class="note" data-testid="upload-coverage">{coverageText(coverage)}</p>
		{/if}
		<div class="plates">
			{#each s.plates as pl (pl.index)}
				<article class="ds-card ds-card--compact rp">
					<div class="rp-head">
						{#if pl.hasThumbnail}
							<img
								src={uploadThumbnailUrl(view.build.id, up.uploadId, pl.index)}
								alt="Plate {pl.index} preview"
								loading="lazy"
								width="72"
								height="72"
							/>
						{/if}
						<div>
							<h4>Plate {pl.index} · {pl.name}</h4>
							<div class="meta">
								{#if pl.runsHint > 1}<b class="warn">Print {pl.runsHint} times</b>{/if}
								{#if pl.estSeconds}~{fmtH(pl.estSeconds)}{/if}
								{#if pl.grams}· {fmt(pl.grams)} g{/if}
								{#if outcome === 'plates' && s.sliced}
									{@const use = plateUse(pl)}
									{#if use !== 'used'}<b class="warn" data-testid="plate-not-used"
											>· {use === 'skipped'
												? 'skipped: no part matched'
												: 'not listed: option not in use'}</b
										>{/if}
								{/if}
							</div>
						</div>
					</div>
					<ul class="objs">
						{#each pl.objects as o (o.id)}
							{@const key = objectKey(pl.index, o.id)}
							{@const b = badge(key)}
							<li class:unmatched={!mapping[key]}>
								<div class="oname" title={up.suggestions.matches[key]?.reason}>
									{o.name}{#if o.count > 1}<b> ×{o.count}</b>{/if}
									<span class="ds-badge ds-badge--sm up-badge {b.cls}">{b.text}</span>
								</div>
								<select bind:value={mapping[key]} aria-label="Part for {o.name}">
									<option value={null}>No match (skip)</option>
									{#each sections as g (g.section)}
										<optgroup label={g.section}>
											{#each g.parts as p (p.slug)}
												<option value={p.slug}>{p.name}{p.variantGroup ? ' (option)' : ''}</option>
											{/each}
										</optgroup>
									{/each}
									{#if customParts.length}
										<optgroup label="Custom parts" data-testid="custom-group">
											{#each customParts as p (p.slug)}
												<option value={p.slug}>{p.name}</option>
											{/each}
										</optgroup>
									{/if}
								</select>
							</li>
						{/each}
					</ul>
					{#if outcome === 'plates' || keepOn}
						{#each pieceCands.filter((c) => c.plates.includes(pl.index)) as c (c.slug)}
							{@const comps = findPart(c.slug)?.components ?? []}
							<fieldset class="pp" data-testid="upload-pieces" data-slug={c.slug}>
								<legend>Pieces of {partName(c.slug)} on this plate</legend>
								{#if keepOn}
									<p class="meta kp-hint" data-testid="keep-pieces-hint">
										{#if isCurrent(c.slug)}
											Recorded now. Change it if it is wrong; your plates keep their numbers.
										{:else}
											Filled in from the object names. Your plates keep their numbers; nothing is
											recorded unless you confirm it below.
										{/if}
									</p>
								{/if}
								<div class="pp-list">
									{#each comps as comp, i (i)}
										{@const other = pieceElsewhere(c.slug, pl.index, i)}
										{@const here = piecesOn(c.slug, pl.index).includes(i)}
										<label class="pp-opt" class:dup={here ? other.length > 0 : other.length === 0}>
											<input
												type="checkbox"
												checked={here}
												onchange={(ev) =>
													togglePiece(c.slug, pl.index, i, ev.currentTarget.checked)}
												data-testid="upload-piece"
												data-piece={i}
											/>
											<span
												>{comp.name}{#if here && other.length}<span class="meta pp-also"
														>also on plate {other.join(', ')}</span
													>{:else if !here && other.length}<span class="meta pp-also"
														>on plate {other.join(', ')}</span
													>{:else if !here}<span class="meta pp-also">not on any plate yet</span
													>{/if}</span
											>
										</label>
									{/each}
								</div>
								{#if keepOn}
									{@const chk = keepChecks[c.slug]}
									<label class="chk kp-confirm">
										<input
											type="checkbox"
											checked={keepConfirmed(c.slug)}
											disabled={!chk?.ok}
											onchange={(ev) => confirmPieces(c.slug, ev.currentTarget.checked)}
											data-testid="keep-pieces-confirm"
										/>
										<span>Record these pieces of {partName(c.slug)} on {platesText(c.plates)}</span>
									</label>
									{#if chk && !chk.ok}
										<p class="meta kp-incomplete" data-testid="keep-pieces-incomplete">
											Not recorded yet: {chk.messages.join('. ')}. The upload still applies without
											them.
										</p>
									{/if}
								{/if}
							</fieldset>
						{/each}
					{/if}
					{#if keepOn}
						{#each keepPieces.notes.filter((n) => n.plate === pl.index) as n (n.slug)}
							<p class="note kp-note" data-testid="keep-pieces-note" data-slug={n.slug}>
								{n.message}
							</p>
						{/each}
					{/if}
					{#if outcome === 'printer'}
						<!-- figures only: nothing is created, so no custom-part rules apply -->
					{:else if customProblems.get(pl.index)}
						<p class="note" role="alert" data-testid="custom-problem">
							{customProblems.get(pl.index)}
						</p>
					{:else if soleCustomPart(planFor(pl, single).parts, customNames)}
						{@const cp = soleCustomPart(planFor(pl, single).parts, customNames)!}
						<p class="meta" data-testid="custom-plan">
							{#if outcome === 'plates'}
								Becomes plate {pl.index} of your custom part <b>{partName(cp)}</b>, replacing its
								current plate{#if s.sliced}; its time and grams come from this plate{/if}.
							{:else}
								Updates the time, grams and picture of the plate of your custom part <b
									>{partName(cp)}</b
								>; its number and name stay.
							{/if}
						</p>
					{/if}
					{#if outcome === 'plates'}
						{@const base = planFor(pl, {})}
						{#if base.perPartRuns}
							{@const plan = planFor(pl, single)}
							<div class="twin" data-testid="twin-plan">
								{#each base.expansions as e (e.key)}
									{@const o = pl.objects.find((x) => objectKey(pl.index, x.id) === e.key)}
									<div class="twin-line">
										<b>{shortName(o?.name ?? '')}</b> →
										{#if plan.perPartRuns}
											{twinText(plan)}
										{:else}
											{partName(e.from)} ({roleLabel(e.from)}) only
										{/if}
									</div>
									<label class="chk">
										<input
											type="checkbox"
											checked={single[e.key] === true}
											onchange={(ev) => (single[e.key] = ev.currentTarget.checked)}
											data-testid="twin-single"
										/>
										Use only {partName(e.from)} (these parts share one source object)
									</label>
								{/each}
								{#if plan.warning}<p class="note">{plan.warning}</p>{/if}
							</div>
						{:else if base.warning}
							<p class="note">{base.warning}</p>
						{/if}
					{/if}
				</article>
			{/each}
		</div>

		{#if startedWarn}
			<div class="note started" role="alert" data-testid="upload-started-warning">
				<b>Printing has started on this build{startedSum ? ` (${startedSum})` : ''}.</b>
				{outcome === 'plates' ? 'Using these plates' : 'Re-arranging'} replaces this build's plates and
				renumbers them.
				{#if attachedRuns > 0}
					{attachedRuns} print log{attachedRuns === 1 ? ' is' : 's are'} attached to the current plates
					and {attachedRuns === 1 ? 'becomes a part log' : 'become part logs'}.
				{/if}
				Part statuses stay as they are. To leave your plates alone, choose “Keep my plates, only learn
				times and grams”.
			</div>
		{:else if attachedRuns > 0}
			<p class="note">
				{attachedRuns} print log{attachedRuns === 1 ? ' is' : 's are'} attached to the current plates.
				They are converted to part logs when you apply; part statuses stay as they are.
			</p>
		{/if}
		{#if customProblems.size && outcome !== 'printer'}
			<p class="blocked" role="alert" data-testid="custom-blocked">
				Fix the custom parts marked above before applying.
			</p>
		{/if}
		{#if onlyCustom}
			<p class="blocked" role="alert" data-testid="custom-only">
				Only custom parts are mapped. “Use these plates” would remove the kit's plates: map a kit
				part too, or choose “Keep my plates, only learn times and grams” to update the custom parts.
			</p>
		{/if}
		{#if outcome === 'plates' && !pieceCheck.ok}
			<div class="blocked" role="alert" data-testid="pieces-blocked">
				<p>Tick every piece of a part that is on more than one plate on exactly one plate:</p>
				<ul>
					{#each pieceCheck.messages as m (m)}<li>{m}</li>{/each}
				</ul>
			</div>
		{/if}
		{#if locked}<p class="blocked" role="alert" data-testid="upload-blocked">{locked}</p>{/if}
		<div class="actions">
			<button class="btn" type="button" onclick={cancel} disabled={phase === 'applying'}
				>Cancel</button
			>
			<button
				class="btn primary"
				type="button"
				onclick={apply}
				disabled={phase === 'applying' ||
					mappedTotal === 0 ||
					!!locked ||
					(outcome === 'printer'
						? !figureCount || !printerChoice
						: customProblems.size > 0 || onlyCustom || !pieceCheck.ok)}
				data-testid="apply-upload"
				>{phase === 'applying'
					? 'Applying…'
					: outcome === 'printer'
						? `Add times for ${chosenPrinter?.name ?? 'the printer'}`
						: outcome === 'template'
							? 'Keep my plates, learn times and grams'
							: 'Use these plates'}</button
			>
		</div>
	{/if}
</section>

<style>
	.blocked {
		margin: var(--sp-3) 0 0;
		padding: var(--sp-4) var(--sp-5);
		border-radius: var(--r-md);
		background: var(--warn-soft);
		color: var(--warn);
		font-size: var(--fs-md);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	/* The content of the upload sheet (a ds-modal): the sheet is the surface, this pads and spaces it */
	.upload {
		display: grid;
		gap: var(--sp-7);
		padding: var(--sp-8);
	}
	.up-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--sp-5);
	}
	h2,
	h3,
	h4 {
		margin: 0;
	}
	h3 {
		font-size: var(--fs-base);
	}
	h4 {
		font-size: var(--fs-md);
	}
	.drop {
		display: grid;
		place-items: center;
		padding: 28px var(--sp-6);
		border: 2px dashed var(--line);
		border-radius: var(--r-lg);
		color: var(--muted);
		cursor: pointer;
		text-align: center;
	}
	.drop.drag {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.progress {
		display: grid;
		gap: var(--sp-3);
	}
	.up-bar {
		display: flex;
		height: 8px;
		background: var(--line);
		border-radius: var(--r-sm);
		overflow: hidden;
	}
	.up-bar span {
		display: block;
		height: 100%;
		background: var(--accent);
		transition: width 0.15s;
	}
	.note {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border-radius: var(--r-md);
		background: var(--warn-soft);
		color: var(--ink);
		font-size: var(--fs-sm);
	}
	.sum {
		overflow-wrap: anywhere;
	}
	.fig {
		display: grid;
		gap: var(--sp-5);
	}
	.fig-pick {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-4);
		font-weight: 600;
	}
	.fig-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	.fig-no {
		color: var(--muted);
	}
	.outcome {
		display: grid;
		gap: var(--sp-4);
	}
	.opt {
		grid-template-columns: auto 1fr;
		gap: var(--sp-5);
		align-items: start;
		background: var(--paper);
		cursor: pointer;
	}
	.opt.on {
		border-color: var(--accent);
		background: var(--accent-soft);
		box-shadow: 0 0 0 1px var(--accent);
	}
	.opt-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
	}
	.note.started {
		border: 1px solid var(--warn);
		overflow-wrap: anywhere;
	}
	.opt.off {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.opt > span {
		display: grid;
		gap: var(--sp-1);
	}
	.fil-map,
	.variants,
	.plates {
		display: grid;
		gap: var(--sp-4);
	}
	.fil {
		display: grid;
		grid-template-columns: 16px 1fr;
		gap: var(--sp-2) var(--sp-4);
		align-items: center;
	}
	.fil select {
		grid-column: 1 / -1;
	}
	.swatch {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		border: 1px solid var(--line);
	}
	.chk {
		display: flex;
		gap: var(--sp-4);
		align-items: baseline;
		flex-wrap: wrap;
	}
	.rp {
		background: var(--paper);
	}
	.rp-head {
		display: flex;
		gap: var(--sp-5);
		align-items: center;
	}
	.rp-head img {
		border-radius: var(--r-md);
		border: 1px solid var(--line);
		background: #fff; /* slicer thumbnails are drawn for a white page: no token */
		object-fit: contain;
		flex: none;
	}
	.warn {
		color: var(--warn);
	}
	.blocked p {
		margin: 0;
	}
	.blocked ul {
		margin: var(--sp-2) 0 0;
		padding-left: var(--sp-6);
		font-weight: 500;
	}
	.pp {
		display: grid;
		gap: var(--sp-3);
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		min-width: 0;
	}
	.pp legend {
		padding: 0 var(--sp-2);
		font-size: var(--fs-sm);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.pp-list {
		display: grid;
		gap: var(--sp-1);
	}
	.pp-opt {
		display: flex;
		gap: var(--sp-4);
		align-items: flex-start;
		min-height: 36px;
		padding: var(--sp-1) 0;
		font-size: var(--fs-md);
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.pp-opt input {
		flex: none;
		width: 20px;
		height: 20px;
		margin: 2px 0 0;
	}
	.kp-hint,
	.kp-incomplete {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.kp-confirm {
		flex-wrap: nowrap;
		align-items: flex-start;
		padding: var(--sp-3) var(--sp-4);
		border-radius: var(--r-md);
		background: var(--accent-soft);
		font-size: var(--fs-md);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.kp-confirm input {
		flex: none;
		width: 20px;
		height: 20px;
		margin: 2px 0 0;
	}
	.kp-note {
		overflow-wrap: anywhere;
	}
	.pp-also {
		margin-left: var(--sp-3);
	}
	.pp-opt.dup {
		color: var(--warn);
	}
	@media (pointer: coarse) {
		.pp-opt {
			min-height: 44px;
			align-items: center;
		}
	}
	.twin {
		display: grid;
		gap: var(--sp-3);
		padding: var(--sp-4) var(--sp-5);
		border-radius: var(--r-md);
		background: var(--accent-soft);
		font-size: var(--fs-sm);
	}
	.twin-line {
		overflow-wrap: anywhere;
	}
	.objs {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.objs li {
		display: grid;
		gap: var(--sp-2);
		padding: var(--sp-3) var(--sp-4);
		border-radius: var(--r-md);
		border: 1px solid transparent;
	}
	.objs li.unmatched {
		background: var(--warn-soft);
		border-color: var(--warn);
	}
	.oname {
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	select {
		width: 100%;
		min-width: 0;
		padding: 7px var(--sp-4);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font-size: var(--fs-md);
	}
	.up-badge {
		margin-left: var(--sp-2);
		vertical-align: 1px;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--sp-4);
		position: sticky;
		bottom: 0;
		padding: var(--sp-4) 0;
		margin-bottom: calc(-1 * var(--sp-4));
		background: var(--card);
	}
	@media (min-width: 761px) {
		.fil {
			grid-template-columns: 16px 1fr minmax(180px, 1fr);
		}
		.fil select {
			grid-column: auto;
		}
		.objs li {
			grid-template-columns: 1fr minmax(200px, 1fr);
			align-items: center;
		}
	}
</style>
