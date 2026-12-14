<script lang="ts">
	import ChairViewer from './ChairViewer.svelte';
	import InfoTip from './InfoTip.svelte';
	import { replacedByPart } from '#lib/domain/variants.ts';
	import {
		compose,
		decompose,
		IDENTITY,
		isMirrored,
		ringInstances,
		setMirrorX,
		tidy,
		type Mat,
		type Vec3
	} from '#lib/client/three/matrix.ts';
	import { savePlacement } from '#lib/client/api.ts';
	import type { PartPlacement, TemplateModelInfo, VariantGroup } from '#lib/domain/types.ts';

	let {
		templateId,
		model,
		parts,
		variantGroups = []
	}: {
		templateId: string;
		model: TemplateModelInfo;
		parts: { slug: string; name: string; section: string }[];
		/** The kit's variant groups: a part of a non-default option can take its replaced parts' place. */
		variantGroups?: VariantGroup[];
	} = $props();

	const clone = (p: PartPlacement): PartPlacement => ({
		slug: p.slug,
		matrix: [...p.matrix],
		instances: p.instances.map((m) => [...m]),
		placed: p.placed
	});
	const fresh = (slug: string): PartPlacement => ({
		slug,
		matrix: [...IDENTITY],
		instances: [],
		placed: false
	});

	// svelte-ignore state_referenced_locally
	const start = Object.fromEntries(
		parts.map((p) => [
			p.slug,
			clone(model.placements.find((x) => x.slug === p.slug) ?? fresh(p.slug))
		])
	);
	let edit = $state<Record<string, PartPlacement>>(start);
	let saved = $state<Record<string, string>>(
		Object.fromEntries(Object.entries(start).map(([k, v]) => [k, JSON.stringify(v)]))
	);
	let selected = $state<string | null>(null);
	let target = $state(0); // 0 = main matrix, n = instances[n-1]
	let filter = $state<'all' | 'placed' | 'unplaced'>('all');
	const filters: ['all' | 'placed' | 'unplaced', string][] = [
		['all', 'All'],
		['placed', 'Placed'],
		['unplaced', 'Not placed']
	];
	let posStep = $state(1);
	let rotStep = $state(1);
	let busy = $state(false);
	let message = $state('');
	let ring = $state({ count: 16, axis: 'x' as 'x' | 'y' | 'z', cx: 208.3, cy: 145, cz: -300 });

	let viewer: ChairViewer | undefined = $state();
	const replacedBy = $derived(replacedByPart(variantGroups));
	const inGlb = $derived(new Set(model.slugs));
	const nameOf = (slug: string) => parts.find((p) => p.slug === slug)?.name ?? slug;
	/** Parts the selected one replaces (default-option parts), only when it has its own geometry. */
	const replaces = $derived(
		selected && inGlb.has(selected)
			? (replacedBy.get(selected) ?? []).filter((s) => s !== selected)
			: []
	);
	const replacesNames = $derived(replaces.map(nameOf).join(', '));
	/** Why the suggestion is unavailable (null = available). */
	const suggestBlock = $derived.by(() => {
		if (!replaces.length || !trs) return null;
		if (!replaces.some((s) => inGlb.has(s) && edit[s]?.placed))
			return `${replacesNames} ${replaces.length === 1 ? 'is' : 'are'} not placed yet, so there is nothing to match. Place ${replaces.length === 1 ? 'it' : 'them'} first.`;
		return null;
	});
	const listed = $derived(
		parts.filter((p) => {
			const placed = edit[p.slug]?.placed && inGlb.has(p.slug);
			return filter === 'all' || (filter === 'placed' ? placed : !placed);
		})
	);
	const current = $derived(selected ? edit[selected] : null);
	const matrix = $derived<Mat | null>(
		current
			? target === 0
				? current.matrix
				: (current.instances[target - 1] ?? current.matrix)
			: null
	);
	const trs = $derived(matrix ? decompose(matrix) : null);
	const dirty = $derived(selected !== null && JSON.stringify(edit[selected]) !== saved[selected]);
	const dirtyCount = $derived(
		Object.keys(edit).filter((s) => JSON.stringify(edit[s]) !== saved[s]).length
	);
	const placementList = $derived(Object.values(edit));

	function select(slug: string | null) {
		selected = slug;
		target = 0;
		message = '';
	}

	function writeMatrix(m: Mat) {
		if (!current) return;
		const t = tidy(m);
		if (target === 0) current.matrix = t;
		else current.instances[target - 1] = t;
	}

	function setPart(group: 'pos' | 'rot', axis: 0 | 1 | 2, value: number) {
		if (!trs || !Number.isFinite(value)) return;
		const next = {
			pos: [...trs.pos] as Vec3,
			rot: [...trs.rot] as Vec3,
			scale: [...trs.scale] as Vec3
		};
		next[group][axis] = value;
		writeMatrix(compose(next));
	}
	function bump(group: 'pos' | 'rot', axis: 0 | 1 | 2, sign: 1 | -1) {
		if (!trs) return;
		setPart(group, axis, trs[group][axis] + sign * (group === 'pos' ? posStep : rotStep));
	}
	function usePosition() {
		if (!selected || !matrix || suggestBlock) return;
		const t = viewer?.suggestTranslation(selected, replaces, target);
		if (!t) {
			message = 'No suggestion: the replaced parts have no placed geometry yet';
			return;
		}
		message = '';
		// Translation entries only: rotation, mirror and scale stay exactly as they are.
		const next = [...matrix] as Mat;
		next[12] = t[0];
		next[13] = t[1];
		next[14] = t[2];
		writeMatrix(next);
	}
	function mirror(on: boolean) {
		if (matrix) writeMatrix(setMirrorX(matrix, on));
	}
	function addInstance() {
		if (!current || !matrix || current.instances.length >= 64) return;
		current.instances.push(tidy(matrix));
		target = current.instances.length;
	}
	function removeInstance() {
		if (!current || target === 0) return;
		current.instances.splice(target - 1, 1);
		target = Math.min(target, current.instances.length);
	}
	function makeRing() {
		if (!current) return;
		const n = Math.max(2, Math.min(65, Math.round(ring.count)));
		current.instances = ringInstances(
			current.matrix,
			n,
			[ring.cx, ring.cy, ring.cz],
			ring.axis
		).map(tidy);
		target = 0;
	}
	function revert() {
		if (!selected) return;
		edit[selected] = clone(JSON.parse(saved[selected]));
		target = 0;
	}
	async function save() {
		if (!selected || !current) return;
		busy = true;
		message = '';
		const slug = selected;
		try {
			const p = await savePlacement(templateId, slug, {
				matrix: current.matrix,
				instances: current.instances,
				placed: current.placed
			});
			saved[slug] = JSON.stringify(clone(p));
			message = 'Saved';
		} catch (e) {
			message = e instanceof Error ? e.message : 'Could not save';
		} finally {
			busy = false;
		}
	}
	const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
</script>

<div class="pe">
	<div class="pe-view">
		<ChairViewer
			bind:this={viewer}
			{model}
			colors={{}}
			placements={placementList}
			{selected}
			dimOthers={selected !== null}
			onpick={(s) => select(s && edit[s] ? s : null)}
		/>
	</div>

	<div class="pe-side">
		<div class="pe-filter">
			<div class="ds-seg ds-seg--sm" role="group" aria-label="Filter parts">
				{#each filters as [f, label] (f)}
					<button type="button" aria-pressed={filter === f} onclick={() => (filter = f)}
						>{label}</button
					>
				{/each}
			</div>
			<span class="pe-count">{listed.length} shown</span>
		</div>
		<ul class="pe-list">
			{#each listed as p (p.slug)}
				{@const e = edit[p.slug]}
				<li>
					<button
						type="button"
						class="pe-part"
						aria-pressed={selected === p.slug}
						onclick={() => select(selected === p.slug ? null : p.slug)}
					>
						<span class="pe-part-name">{p.name}</span>
						<span
							class="ds-state"
							class:ds-state--ok={inGlb.has(p.slug) && e.placed}
							class:ds-state--warn={inGlb.has(p.slug) && !e.placed}
							class:ds-state--todo={!inGlb.has(p.slug)}
						>
							{#if !inGlb.has(p.slug)}no 3D{:else if e.placed}placed{:else}not placed{/if}
							{#if JSON.stringify(e) !== saved[p.slug]}
								(unsaved){/if}
						</span>
					</button>
				</li>
			{/each}
		</ul>
	</div>

	{#if current && trs && selected}
		<div class="pe-edit">
			<div class="pe-line">
				<h3>{parts.find((p) => p.slug === selected)?.name}</h3>
				<span class="pe-slug">{selected}</span>
				<span class="pe-sp"></span>
				<label class="pe-check"
					><input type="checkbox" bind:checked={current.placed} /> Show on the 3D chair</label
				>
			</div>
			{#if !inGlb.has(selected)}
				<p class="muted pe-note">
					This part has no geometry in the model (its STEP file was not in the zip).
				</p>
			{/if}

			<div class="pe-line">
				<span class="pe-lab">Copy</span>
				<div class="ds-seg ds-seg--sm" role="group" aria-label="Copies">
					<button type="button" aria-pressed={target === 0} onclick={() => (target = 0)}
						>Main</button
					>
					{#each current.instances.map((_, k) => k) as i (i)}
						<button type="button" aria-pressed={target === i + 1} onclick={() => (target = i + 1)}
							>#{i + 1}</button
						>
					{/each}
				</div>
				<button type="button" class="btn ghost sm" onclick={addInstance}>Add a copy</button>
				<button type="button" class="btn ghost sm" disabled={target === 0} onclick={removeInstance}
					>Remove</button
				>
			</div>

			{#if replaces.length}
				<div class="pe-line">
					<button
						type="button"
						class="btn sm"
						data-testid="pe-use-replaced"
						disabled={suggestBlock !== null}
						onclick={usePosition}>Use the position of {replacesNames}</button
					>
					<InfoTip label="About using the position of the replaced parts">
						{suggestBlock ??
							'Moves this copy so its centre sits on the centre of the parts it replaces. Only the position changes, not the rotation; nothing is saved until you press Save.'}
					</InfoTip>
				</div>
			{/if}

			<div class="pe-axes">
				{#each [['pos', 'Position (mm)'], ['rot', 'Rotation (deg, XYZ)']] as [group, label] (group)}
					<fieldset>
						<legend>{label}</legend>
						<div class="pe-triple">
							{#each ['X', 'Y', 'Z'] as axisName, a (axisName)}
								{@const g = group as 'pos' | 'rot'}
								{@const ax = a as 0 | 1 | 2}
								<div class="pe-num">
									<span class="pe-ax">{axisName}</span>
									<button
										type="button"
										class="btn sm pe-step"
										aria-label="{axisName} minus"
										onclick={() => bump(g, ax, -1)}>−</button
									>
									<input
										type="number"
										step="any"
										aria-label="{label} {axisName}"
										data-testid="pe-{g}-{axisName.toLowerCase()}"
										value={fmt(trs[g][ax])}
										onchange={(e) => setPart(g, ax, e.currentTarget.valueAsNumber)}
									/>
									<button
										type="button"
										class="btn sm pe-step"
										aria-label="{axisName} plus"
										onclick={() => bump(g, ax, 1)}>+</button
									>
								</div>
							{/each}
						</div>
					</fieldset>
				{/each}
			</div>

			<div class="pe-line">
				<label class="pe-check">
					<input
						type="checkbox"
						checked={isMirrored(matrix!)}
						onchange={(e) => mirror(e.currentTarget.checked)}
					/>
					Mirror across X (this copy)
				</label>
				<label class="pe-pick">
					Position step
					<select bind:value={posStep}
						><option value={1}>1 mm</option><option value={10}>10 mm</option></select
					>
				</label>
				<label class="pe-pick">
					Rotation step
					<select bind:value={rotStep}
						><option value={1}>1°</option><option value={15}>15°</option><option value={90}
							>90°</option
						></select
					>
				</label>
			</div>

			<details class="pe-ring">
				<summary>Arrange in a ring…</summary>
				<div class="pe-line">
					<label class="pe-pick"
						>Copies <input type="number" min="2" max="65" bind:value={ring.count} /></label
					>
					<label class="pe-pick">
						Axis
						<select bind:value={ring.axis}
							><option>x</option><option>y</option><option>z</option></select
						>
					</label>
					<label class="pe-pick"
						>Center X <input type="number" step="any" bind:value={ring.cx} /></label
					>
					<label class="pe-pick">Y <input type="number" step="any" bind:value={ring.cy} /></label>
					<label class="pe-pick">Z <input type="number" step="any" bind:value={ring.cz} /></label>
					<button type="button" class="btn sm" onclick={makeRing}>Replace instances</button>
				</div>
				<p class="muted pe-note">
					Array around an axis (tire segments, rim halves). The main matrix is copy 1; the others
					are spaced evenly around the axis.
				</p>
			</details>

			<div class="pe-line pe-foot">
				<button type="button" class="btn primary" disabled={busy || !dirty} onclick={save}
					>{busy ? 'Saving…' : 'Save'}</button
				>
				<button type="button" class="btn" disabled={!dirty} onclick={revert}>Revert</button>
				{#if message}<span class="muted" role="status">{message}</span>{/if}
				{#if dirtyCount > 1}<span class="muted">{dirtyCount} parts have unsaved changes</span>{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.pe {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-areas: 'view' 'side' 'edit';
		min-width: 0;
	}
	.pe-view {
		grid-area: view;
		height: 300px;
		min-width: 0;
		background: var(--card);
		overflow: hidden;
	}
	.pe-side {
		grid-area: side;
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		min-height: 0;
		max-height: 236px;
		border-top: 1px solid var(--line);
	}
	.pe-edit {
		grid-area: edit;
		display: grid;
		gap: var(--sp-6);
		padding: var(--sp-6) var(--sp-7) var(--sp-7);
		border-top: 1px solid var(--line);
		min-width: 0;
	}
	@media (min-width: 900px) {
		.pe {
			grid-template-columns: minmax(0, 1fr) 340px;
			grid-template-rows: auto auto;
			grid-template-areas: 'view side' 'edit side';
			align-items: start;
		}
		.pe-view {
			height: 430px;
		}
		.pe-side {
			max-height: none;
			border-top: 0;
			border-left: 1px solid var(--line);
			align-self: stretch;
		}
		/* the list is the scroller: it adds no height of its own, so the side column takes the
		   height of the view and editor beside it */
		.pe-list {
			contain: size;
		}
		.pe-edit {
			align-self: stretch;
		}
	}

	.pe-filter {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
		padding: var(--sp-2) var(--sp-5);
		border-bottom: 1px solid var(--line);
		flex-wrap: wrap;
	}
	.pe-count {
		margin-left: auto;
		font-size: var(--fs-sm);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.pe-list {
		list-style: none;
		margin: 0;
		padding: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.pe-part {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-5);
		width: 100%;
		min-height: 36px;
		padding: var(--sp-3) var(--sp-7);
		border: 0;
		border-top: 1px solid var(--line);
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: var(--fs-md);
		text-align: left;
		cursor: pointer;
	}
	.pe-list li:first-child .pe-part {
		border-top: 0;
	}
	.pe-part:hover {
		background: var(--accent-soft);
	}
	.pe-part[aria-pressed='true'] {
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 1px var(--accent);
		font-weight: 600;
	}
	.pe-part-name {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.pe-part .ds-state {
		font-weight: 400;
		white-space: normal;
		text-align: right;
	}

	.pe-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2) var(--sp-5);
	}
	.pe-line h3 {
		margin: 0;
	}
	.pe-sp {
		flex: 1;
	}
	.pe-slug {
		font: var(--fs-sm) var(--f-mono);
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.pe-lab {
		font-size: var(--fs-sm);
		font-weight: 600;
		color: var(--muted);
	}
	.pe-note {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.pe-check,
	.pe-pick {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		min-height: 32px;
		font-size: var(--fs-md);
	}
	.pe-check input {
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}
	.pe-pick {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pe-pick select,
	.pe-pick input {
		width: 6.5em;
		padding: var(--sp-2) var(--sp-3);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font: var(--fs-sm) var(--f-mono);
	}
	.pe-axes {
		display: grid;
		gap: var(--sp-6);
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		min-width: 0;
	}
	legend {
		padding: 0;
		margin-bottom: var(--sp-3);
		font-size: var(--fs-sm);
		font-weight: 600;
		color: var(--muted);
	}
	.pe-triple {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--sp-3) var(--sp-6);
	}
	.pe-num {
		display: grid;
		grid-template-columns: 1.1em auto minmax(0, 1fr) auto;
		gap: var(--sp-2);
		align-items: center;
	}
	.pe-ax {
		font: 600 var(--fs-sm) var(--f-mono);
		color: var(--muted);
	}
	.pe-step {
		padding: 0;
		width: 32px;
		min-height: 32px;
		font-weight: 600;
	}
	.pe-num input {
		min-width: 0;
		width: 100%;
		height: 32px;
		box-sizing: border-box;
		padding: 0 var(--sp-3);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font: var(--fs-md) var(--f-mono);
		text-align: right;
	}
	.pe-ring summary {
		cursor: pointer;
		font-weight: 600;
		color: var(--accent);
		min-height: 32px;
		display: flex;
		align-items: center;
	}
	.pe-ring[open] > :not(summary) {
		margin-top: var(--sp-4);
	}
	.pe-foot {
		padding-top: var(--sp-2);
	}
	@media (pointer: coarse) {
		.pe-part {
			min-height: 44px;
		}
		.pe-step {
			width: 44px;
			min-height: 44px;
		}
		.pe-num input,
		.pe-pick select,
		.pe-pick input {
			height: 44px;
			font-size: 16px;
		}
		.pe-check,
		.pe-pick {
			min-height: 44px;
		}
		.pe-ring summary {
			min-height: 44px;
		}
	}
	@media (max-width: 760px) {
		.pe-triple {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
