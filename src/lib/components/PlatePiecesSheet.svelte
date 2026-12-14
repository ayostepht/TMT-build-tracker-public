<script lang="ts">
	import Icon from './Icon.svelte';
	import { setPartPiecesApi } from '#lib/client/api.ts';
	import { currentPieceAssignment, validateViewPieces } from '#lib/domain/index.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	/**
	 * "Pieces on this plate…": for a part with several pieces that sits on two or more plates, say which
	 * plate each piece is printed on. Every piece goes on exactly one plate (`validatePartPieces` says
	 * what is missing or doubled; Save stays off until it is right). "Whole part on every plate" clears
	 * the assignment. Existing print logs are not changed. `plateNumber` is the plate the maker came
	 * from (its pieces are marked). Renders only the sheet; the parent sets `open`.
	 */
	let {
		slug,
		open = $bindable(false),
		plateNumber = null
	}: { slug: string; open?: boolean; plateNumber?: number | null } = $props();

	const ctx = getBuildCtx();
	const uid = $props.id();
	let dlg = $state<HTMLDialogElement>();
	let trigger: HTMLElement | null = null;
	let busy = $state(false);
	let failure = $state('');
	// piece index -> plate number ('' = not placed yet)
	let pick = $state<Record<number, number | ''>>({});

	const part = $derived(ctx.view.parts.find((p) => p.slug === slug));
	const holding = $derived(ctx.view.plates.filter((p) => p.parts.includes(slug)));
	const current = $derived(currentPieceAssignment(ctx.view, slug));
	const printing = $derived(ctx.view.state[slug]?.status === 'Printing');

	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			const cur = currentPieceAssignment(ctx.view, slug);
			const next: Record<number, number | ''> = {};
			(part?.components ?? []).forEach((_, i) => (next[i] = ''));
			for (const [pn, list] of Object.entries(cur ?? {}))
				for (const i of list) next[i] = Number(pn);
			pick = next;
			failure = '';
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	const proposal = $derived.by(() => {
		// Every plate holding the part names it (even with no piece yet), so an empty sheet is checked
		// too: the validator only looks at parts the proposal names.
		const out: Record<number, Record<string, number[]>> = Object.fromEntries(
			holding.map((p) => [p.number, { [slug]: [] as number[] }])
		);
		for (const [i, pn] of Object.entries(pick)) {
			if (pn === '') continue;
			out[pn][slug].push(Number(i));
		}
		return out;
	});
	const check = $derived(validateViewPieces(ctx.view, proposal));
	const counts = $derived(
		holding.map((p) => ({ plate: p, n: proposal[p.number]?.[slug]?.length ?? 0 }))
	);
	const message = $derived(
		printing
			? `${part?.name ?? 'This part'} is printing now. Take it off the printer first.`
			: (check.messages[0] ?? '')
	);

	async function save() {
		if (!check.ok || busy || printing) return;
		busy = true;
		failure = '';
		const body: Record<number, number[]> = {};
		for (const p of holding)
			body[p.number] = (proposal[p.number]?.[slug] ?? []).sort((a, b) => a - b);
		const ok = await ctx.act(() => setPartPiecesApi(ctx.id, slug, body));
		busy = false;
		if (ok) open = false;
		else failure = ctx.error ?? 'That did not save.';
	}
	async function clear() {
		if (busy || printing) return;
		busy = true;
		failure = '';
		const ok = await ctx.act(() => setPartPiecesApi(ctx.id, slug, null));
		busy = false;
		if (ok) open = false;
		else failure = ctx.error ?? 'That did not save.';
	}
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-t"
	data-testid="plate-pieces-sheet"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open && part}
		<div class="ppx">
			<header class="ds-modal__head ppx-head">
				<h2 id="{uid}-t">Pieces of {part.name} per plate</h2>
				<button
					class="ppx-x ds-hit"
					type="button"
					aria-label="Cancel"
					onclick={() => (open = false)}><Icon name="close" size={22} /></button
				>
			</header>
			<div class="ds-modal__body ppx-body">
				<p class="meta">
					{part.name} is printed on {holding.length} plates. Say which plate each of its {part
						.components.length} pieces is on; each plate then tracks its own pieces. Logs you already
					made stay as they are.
				</p>
				<ul class="ppx-list">
					{#each part.components as c, i (i)}
						<li class="ppx-item">
							<label for="{uid}-p{i}">
								<span class="ppx-name">{c.name}</span>
								{#if c.settings}<small class="meta">{c.settings}</small>{/if}
							</label>
							<select
								id="{uid}-p{i}"
								class="ppx-sel"
								data-testid="plate-pieces-select"
								aria-label="Plate for {c.name}"
								bind:value={pick[i]}
							>
								<option value="">Choose a plate</option>
								{#each holding as p (p.number)}
									<option value={p.number}
										>Plate {p.number}{p.number === plateNumber ? ' (this plate)' : ''}</option
									>
								{/each}
							</select>
						</li>
					{/each}
				</ul>
				<p class="meta num ppx-sum" data-testid="plate-pieces-summary">
					{counts
						.map((c) => `Plate ${c.plate.number}: ${c.n} of ${part.components.length}`)
						.join(' · ')}
				</p>
				{#if message}<p class="ppx-err" role="alert" data-testid="plate-pieces-error">
						{message}
					</p>{/if}
				{#if failure}<p class="ppx-err" role="alert">{failure}</p>{/if}
			</div>
			<footer class="ds-modal__foot ppx-foot">
				<button
					class="btn primary"
					type="button"
					data-testid="plate-pieces-save"
					disabled={!check.ok || busy || printing}
					onclick={save}>Save</button
				>
				{#if current}
					<button
						class="btn"
						type="button"
						data-testid="plate-pieces-clear"
						disabled={busy || printing}
						onclick={clear}>Whole part on every plate</button
					>
				{/if}
				<button class="btn ghost" type="button" onclick={() => (open = false)}>Cancel</button>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.ppx-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.ppx-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.ppx-x {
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
	.ppx-list {
		list-style: none;
		margin: var(--sp-4) 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
	}
	.ppx-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
		min-height: 44px;
		padding: var(--sp-2) var(--sp-4);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
	}
	.ppx-item label {
		min-width: 0;
		display: grid;
	}
	.ppx-name {
		font-weight: 600;
	}
	.ppx-sel {
		flex: none;
		min-height: 36px;
		max-width: 50%;
	}
	@media (pointer: coarse) {
		.ppx-sel {
			font-size: 16px;
			min-height: 44px;
		}
	}
	.ppx-err {
		margin: var(--sp-3) 0 0;
		color: var(--bad);
		font-weight: 600;
	}
	.ppx-foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
	@media (max-width: 760px) {
		.ppx-foot :global(.btn) {
			flex: 1 1 100%;
		}
	}
</style>
