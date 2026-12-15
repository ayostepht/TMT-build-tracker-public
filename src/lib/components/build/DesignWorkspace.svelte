<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { filamentStats, roleLabel } from '#lib/domain/index.ts';
	import {
		applyPartRole,
		designColors,
		designParts,
		hiddenSlugs,
		paletteReset,
		roleBlockedReason
	} from '#lib/domain/design.ts';
	import { swatchColors } from '#lib/domain/share-picture.ts';
	import { standInMap } from '#lib/domain/variants.ts';
	import {
		customPartColors,
		customStandInMap,
		customStandInPart
	} from '#lib/domain/custom-standins.ts';
	import type { BuildView } from '#lib/domain/types.ts';
	import { localAct } from '#lib/components/design/local-act.ts';
	import { getArrangement, setBuildDesign, setVariant, updateFilament } from '#lib/client/api.ts';
	import { createCoalescer } from '#lib/client/coalesce.ts';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import VariantChooser from '#lib/components/VariantChooser.svelte';
	import ModelStage from '#lib/components/design/ModelStage.svelte';
	import PalettePanel, { type PalettePreview } from '#lib/components/design/PalettePanel.svelte';
	import PartList from '#lib/components/design/PartList.svelte';
	import PartSheet from '#lib/components/design/PartSheet.svelte';
	import DesignActions from '#lib/components/design/share/DesignActions.svelte';
	import SlotPanel from '#lib/components/design/SlotPanel.svelte';
	import SwatchPicker, { type PickedFilament } from '#lib/components/design/SwatchPicker.svelte';
	import { prefetchSwatches } from '#lib/client/swatches.ts';

	/**
	 * `embedded`: shown inside the setup wizard's Colors step. Same workspace and behaviour; it
	 * only fills the height left under the wizard's step bar (desktop) and drops the "Next" link.
	 */
	let { embedded = false }: { embedded?: boolean } = $props();
	const ctx = getBuildCtx();

	type Tab = 'options' | 'colors' | 'palettes' | 'parts';
	/** Options comes first (parts are chosen before colors); absent without variants and in the wizard (its own Options step). */
	const hasOptions = $derived(!embedded && ctx.view.variantGroups.length > 0);
	const tabs = $derived<{ id: Tab; label: string }[]>([
		...(hasOptions ? [{ id: 'options' as const, label: 'Options' }] : []),
		{ id: 'colors', label: 'Colors' },
		{ id: 'palettes', label: 'Palettes' },
		{ id: 'parts', label: 'Parts' }
	]);
	/**
	 * Opens on Options for a fresh build: every option still at its default and no color or option
	 * change in the activity log yet (nothing server-side is added for this). The wizard has its own
	 * Options step, so it always opens on Colors.
	 */
	function firstTab(): Tab {
		const v = ctx.view;
		if (embedded || !v.variantGroups.length) return 'colors';
		const atDefaults = v.variantGroups.every(
			(g) => (v.variantChoices[g.key] ?? g.defaultOption) === g.defaultOption
		);
		const touched = v.activity.some(
			(a) =>
				a.kind.startsWith('design.') || a.kind === 'filament.update' || a.kind === 'build.variant'
		);
		return atDefaults && !touched ? 'options' : 'colors';
	}
	let root = $state<HTMLElement>();
	/** Desktop: height left below the workspace top edge (minus the wizard bar, or a small margin on the Design tab). */
	let fill = $state('');
	$effect(() => {
		if (!root) return;
		const el = root;
		const measure = () => {
			if (!window.matchMedia('(min-width: 900px)').matches) {
				fill = '';
				return;
			}
			const top = el.getBoundingClientRect().top + window.scrollY;
			fill = `${Math.max(480, Math.round(window.innerHeight - top - (embedded ? 84 : 16)))}px`;
		};
		measure();
		window.addEventListener('resize', measure);
		// A banner appearing above the workspace (a refusal's sentence) moves its top edge down: measure again,
		// or the panes end below the viewport and the Apply bar is cut off.
		const ro = new ResizeObserver(measure);
		ro.observe(document.body);
		return () => {
			window.removeEventListener('resize', measure);
			ro.disconnect();
		};
	});
	/** Height of the build's sticky tab bar (0 in the wizard): the pinned stage sits right under it. */
	let stick = $state(0);
	$effect(() => {
		if (!root) return;
		const nav = embedded ? null : document.querySelector<HTMLElement>('nav.tabs');
		if (!nav) {
			stick = 0;
			return;
		}
		const m = () => (stick = Math.ceil(nav.getBoundingClientRect().height));
		m();
		const ro = new ResizeObserver(m);
		ro.observe(nav);
		return () => ro.disconnect();
	});
	// Warm the catalog while the phone is idle, so the picker and the palettes open without a wait.
	$effect(() => prefetchSwatches());
	let tab = $state<Tab>(firstTab());
	let paletteSeen = $state(false);
	/** Palette shown in 3D but not saved. */
	let preview = $state<PalettePreview | null>(null);
	/** role → filament the user just picked, shown at once while the save is in flight. */
	let optimistic = $state<Record<string, PickedFilament>>({});
	let picker = $state<{ mode: 'edit'; role: string } | { mode: 'new' } | null>(null);

	let selected = $state<string | null>(null);
	let bothSides = $state(true);
	let roleFilter = $state<string | null>(null);
	let tabsH = $state(0);
	/** Where the selection came from, so closing returns focus there. */
	let origin: 'row' | 'canvas' = 'canvas';
	/** slug → role the user just chose, shown at once while the save is in flight. */
	let pending = $state<Record<string, string>>({});
	/** slug → "Lock part color" the user just chose, shown at once while the save is in flight. */
	let pendingLock = $state<Record<string, boolean>>({});
	let ready = $state<{ rendered: string[]; unplaced: string[] } | null>(null);
	let stage = $state<ReturnType<typeof ModelStage>>();

	// The view with the user's not-yet-saved changes applied (part moves, picked filaments,
	// a previewed palette): drives 3D colors, totals and lists. A previewed palette also shows what
	// applying it does to part-level changes: unlocked parts back on their kit slot.
	const live = $derived.by((): BuildView => {
		const v = ctx.view;
		const fil = { ...optimistic, ...(preview?.slots ?? {}) };
		const hasLock = Object.keys(pendingLock).length > 0;
		const resets: Record<string, string> = {};
		if (preview) {
			for (const p of paletteReset(v).reset) {
				const to = v.filaments.find((f) => f.key === p.defaultRole);
				const cur = to ? { ...to, ...fil[to.key] } : null;
				if (cur && !roleBlockedReason(p, cur)) resets[p.slug] = p.defaultRole;
			}
		}
		const roleOf = { ...resets, ...pending };
		if (!Object.keys(roleOf).length && !Object.keys(fil).length && !hasLock) return v;
		const ov = <T extends { slug: string; role: string; locked: boolean }>(p: T): T => {
			const role = roleOf[p.slug] ?? p.role;
			const locked = pendingLock[p.slug] ?? p.locked;
			return role === p.role && locked === p.locked ? p : { ...p, role, locked };
		};
		return {
			...v,
			filaments: v.filaments.map((f) => (fil[f.key] ? { ...f, ...fil[f.key] } : f)),
			parts: v.parts.map(ov),
			allParts: v.allParts.map(ov)
		};
	});
	const colors = $derived.by(() => {
		const out = designColors(live);
		// A custom piece's color is its filament slot, not the design's; it paints the shapes it stands in for.
		Object.assign(out, customPartColors(live, new Set(Object.values(standIns))));
		if (!preview) return out;
		// Locked parts on a slot the previewed palette recolors keep their current color.
		for (const p of ctx.view.allParts) {
			const cur = ctx.view.filaments.find((f) => f.key === p.role);
			if (p.locked && cur && preview.slots[p.role] && !pending[p.slug]) out[p.slug] = cur.hex;
		}
		return out;
	});
	const hidden = $derived(hiddenSlugs(live));
	/**
	 * Parts that stand in for other parts' shapes in the 3D preview (display only), replaced slug →
	 * replacing slug: chosen variant parts without a model of their own or set to "Not printing", and custom pieces that replace
	 * kit parts marked "Not printing" (a custom piece has no model). Empty when nothing is replaced.
	 */
	const standIns = $derived.by((): Record<string, string> => {
		const model = ctx.view.model;
		if (!model) return {};
		const placed = new Set(model.placements.filter((p) => p.placed).map((p) => p.slug));
		const inGlb = new Set(model.slugs);
		const hasGeometry = (s: string) => inGlb.has(s) && placed.has(s);
		const skippedKit = ctx.view.skipped.filter((s) => !s.custom).map((s) => s.slug);
		const out = customStandInMap(ctx.view.customPieces, skippedKit, hasGeometry);
		// A variant stand-in already on a slug keeps it. A replacing part set to "Not printing" owns the
		// replaced shapes even when it has a model of its own (its own mesh stays hidden).
		const notPrinting = new Set(skippedKit);
		for (const [k, v] of standInMap(
			ctx.view.variantGroups,
			ctx.view.variantChoices,
			hasGeometry,
			(s) => notPrinting.has(s)
		))
			out.set(k, v);
		return Object.fromEntries(out);
	});
	/** replacing slug → names of the parts whose shape it borrows, for the part sheet line. */
	const borrowed = $derived.by((): Record<string, string[]> => {
		const out: Record<string, string[]> = {};
		for (const [replaced, owner] of Object.entries(standIns)) {
			const name = ctx.view.allParts.find((p) => p.slug === replaced)?.name;
			if (name) (out[owner] ??= []).push(name);
		}
		return out;
	});
	/** Distinct colors of the visible parts, most used first: the swatches of "Share a picture". */
	const pictureSwatches = $derived(swatchColors(live, colors));
	const stats = $derived(filamentStats(live));
	// A tap on a shape a custom piece stands in for selects that piece: it has no slot to move or lock
	// (its color is set under Custom parts), so its sheet is a reduced one.
	const part = $derived(
		live.allParts.find((p) => p.slug === selected) ??
			(selected && borrowed[selected] ? customStandInPart(live, selected) : null)
	);
	/**
	 * A part set to "Not printing" is not drawn: selecting it must not dim the whole chair. One that
	 * stands in for other parts' shapes is still drawn (as those shapes), so it highlights as usual.
	 */
	const stageSelected = $derived(
		selected !== null && ctx.view.skipped.some((s) => s.slug === selected) && !borrowed[selected]
			? null
			: selected
	);

	// Parts without a visible 3D counterpart, so the list can say so.
	const noPreview = $derived.by((): string[] => {
		if (!ctx.view.model || !ready) return [];
		const shown = ready.rendered;
		return designParts(ctx.view)
			.filter((p) => !shown.includes(p.slug) && !borrowed[p.slug])
			.map((p) => p.slug);
	});

	// "Plates and export are out of date": the same server rule Files uses (`arrangement.stale`),
	// shown here for real builds with a printer, where the colour or part change was made.
	let platesStale = $state(false);
	let dismissedKey = $state<string | null>(null);
	const staleKey = $derived(
		JSON.stringify([
			ctx.view.parts.map((p) => [p.slug, p.role]),
			ctx.view.filaments.map((f) => [f.key, f.hex, f.material]),
			ctx.view.plates.map((p) => [p.number, p.parts, p.source]),
			ctx.view.printer
		])
	);
	// Each check counts against the per-user expensive-read budget: recolors in quick succession
	// collapse into one request, and never more than one runs at a time.
	const staleLoads = createCoalescer();
	$effect(() => () => staleLoads.cancel());
	$effect(() => {
		void staleKey;
		if (embedded || !ctx.canEdit || ctx.view.build.kind !== 'build' || !ctx.view.printer) {
			staleLoads.cancel();
			platesStale = false;
			return;
		}
		const id = ctx.id;
		staleLoads.schedule(() =>
			getArrangement(id)
				.then((r) => (platesStale = r.stale))
				.catch(() => {})
		);
	});
	const showStale = $derived(platesStale && dismissedKey !== staleKey);

	function openPicker(p: NonNullable<typeof picker>) {
		picker = p;
		// On phones the stage is pinned above the sheet, so the recolor stays visible without scrolling.
	}

	function setTab(t: Tab) {
		tab = t;
		// Choosing a tab (also re-choosing the current one) drops any un-applied palette preview.
		if (t === 'palettes') paletteSeen = true;
		preview = null;
	}

	/** Arrow keys / Home / End move between the mode tabs (roving tabindex). */
	function tabKey(e: KeyboardEvent) {
		const i = tabs.findIndex((t) => t.id === tab);
		const n =
			e.key === 'ArrowRight'
				? (i + 1) % tabs.length
				: e.key === 'ArrowLeft'
					? (i + tabs.length - 1) % tabs.length
					: e.key === 'Home'
						? 0
						: e.key === 'End'
							? tabs.length - 1
							: -1;
		if (n < 0) return;
		e.preventDefault();
		setTab(tabs[n].id);
		document.getElementById(`tab-${tabs[n].id}`)?.focus();
	}

	/** Spoken (not shown) confirmation of a color or part change, for screen reader users. */
	let announce = $state('');

	async function move(role: string) {
		if (!part) return;
		const r = applyPartRole(live, part.slug, role, { bothSides });
		if (!Object.keys(r.changes).length) return;
		const to = live.filaments.find((f) => f.key === role);
		const n = Object.keys(r.changes).length;
		announce = `${part.name}${n > 1 ? ` and ${n - 1} matching part${n > 2 ? 's' : ''}` : ''} moved to ${roleLabel(role, to, live.filaments)}`;
		pending = { ...pending, ...r.changes };
		await ctx.act(() => setBuildDesign(ctx.id, { partRoles: r.changes }));
		const next = { ...pending };
		for (const [slug, v] of Object.entries(r.changes)) if (next[slug] === v) delete next[slug];
		pending = next;
	}

	// A lock covers only the tapped part: "Both sides" applies to colour moves, never to locks.
	async function lock(on: boolean) {
		if (!part) return;
		const slug = part.slug;
		announce = `${part.name} part color ${on ? 'locked' : 'unlocked'}`;
		pendingLock = { ...pendingLock, [slug]: on };
		await ctx.act(() => setBuildDesign(ctx.id, { lock: { slugs: [slug], locked: on } }));
		const next = { ...pendingLock };
		if (next[slug] === on) delete next[slug];
		pendingLock = next;
	}

	/** "Not printing this part" / "Bring back": not a design change, so it never touches part roles. */
	async function skipPart() {
		if (!part) return;
		announce = `${part.name} set to not printing`;
		await ctx.skipParts([part.slug], part.name);
	}
	async function restorePart() {
		if (!part) return;
		announce = `${part.name} brought back`;
		await ctx.restoreSkipped([part.slug]);
	}

	/** role → token of the latest pick, so only the newest save of a slot clears its optimistic color. */
	const pickTokens: Record<string, number> = {};
	let pickSeq = 0;

	/** The sentence of the newest refused pick, shown (and announced) at the picker; null when the last pick saved. */
	let pickError = $state<string | null>(null);
	/** Height of the pinned sentence: the swatches keep that much clear below it when scrolled to. */
	let pickErrH = $state(0);
	// A sentence belongs to the picker session it came from.
	$effect(() => {
		if (!picker) pickError = null;
	});

	/** Resolves to whether the save worked, so the picker can stop presenting a refused color. */
	async function pickFilament(role: string, v: PickedFilament): Promise<boolean> {
		const token = ++pickSeq;
		pickTokens[role] = token;
		optimistic = { ...optimistic, [role]: v };
		announce = `${roleLabel(
			role,
			live.filaments.find((f) => f.key === role),
			live.filaments
		)} is now ${v.name}, ${v.material}`;
		// `localAct` re-fetches the view whether the save worked or not, so by now the server's value is the
		// truth: drop ours, unless a newer pick of this slot is in flight.
		let ok: boolean;
		try {
			// Not `ctx.act`: a refusal is told once, by the pinned line at the picker, not also by the page banner.
			const r = await localAct(ctx, () => updateFilament(ctx.id, role, v));
			ok = r.ok;
			// Only the newest pick of the slot may speak: a stale result must not overwrite a newer one.
			if (pickTokens[role] === token) {
				if (picker?.mode === 'edit' && picker.role === role) pickError = r.ok ? null : r.error;
				// The picker was closed meanwhile: no line to show it in, so the page banner tells it.
				else if (!r.ok) ctx.error = r.error;
			}
		} finally {
			if (pickTokens[role] === token) {
				delete pickTokens[role];
				const next = { ...optimistic };
				delete next[role];
				optimistic = next;
			}
		}
		return ok;
	}

	async function addSlot(v: PickedFilament) {
		picker = null;
		announce = `Added a color slot: ${v.name}, ${v.material}`;
		await ctx.act(() => setBuildDesign(ctx.id, { addRole: v }));
	}

	const pickerSlot = $derived.by(() => {
		const p = picker;
		return p?.mode === 'edit' ? live.filaments.find((f) => f.key === p.role) : undefined;
	});
	// Close the picker if its slot disappears or the user loses edit rights.
	$effect(() => {
		if (picker && (!ctx.canEdit || (picker.mode === 'edit' && !pickerSlot))) picker = null;
	});

	function pick(slug: string | null, from: 'row' | 'canvas' = 'canvas') {
		// Picking the selected part again toggles it off.
		slug = slug === selected ? null : slug;
		if (slug) origin = from;
		selected = slug;
	}

	/** Deselect and hand focus back to where the selection started (its list row, else the stage). */
	function closePart() {
		const slug = selected;
		selected = null;
		queueMicrotask(() => {
			const row =
				origin === 'row' && slug
					? document.querySelector<HTMLElement>(
							`[data-testid="part-row"][data-slug="${CSS.escape(slug)}"]`
						)
					: null;
			if (row && row.offsetParent) row.focus();
			else stage?.focusStage();
		});
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && selected !== null && !picker) closePart();
	}}
/>

<svelte:head
	>{#if !embedded}<title>Design · {ctx.view.build.name} · TMT Build Tracker</title
		>{/if}</svelte:head
>

<div
	class="design"
	class:embedded
	class:pickopen={picker !== null}
	bind:this={root}
	data-testid="design-workspace"
	style="--stick:{stick}px;--tabsh:{tabsH}px;{fill ? `--fill:${fill}` : ''}"
>
	<div
		class="sr-only"
		role="status"
		aria-live="polite"
		aria-atomic="true"
		data-testid="design-announce"
	>
		{announce}
	</div>
	<div class="stagecol">
		<div class="stagebox">
			<ModelStage
				bind:this={stage}
				model={ctx.view.model}
				{colors}
				{hidden}
				{standIns}
				selected={stageSelected}
				dimOthers={stageSelected !== null}
				onpick={(s) => pick(s, 'canvas')}
				raised={part !== null}
				onready={(info) => (ready = info)}
				siteAdmin={page.data.siteAdmin === true}
				addFilesHref={resolve('/(app)/builds/[id]/files', { id: ctx.id }) + '#settings'}
			/>
			{#if part}
				<div class="chipwrap">
					<PartSheet
						view={live}
						{part}
						bind:bothSides
						noPreview={noPreview.includes(part.slug)}
						borrowedFrom={borrowed[part.slug] ?? []}
						onmove={move}
						onlock={lock}
						onskip={skipPart}
						onrestore={restorePart}
						onclose={closePart}
						oncolors={() => setTab('parts')}
					/>
				</div>
			{/if}
			{#if preview}
				<p
					class="prev"
					class:low={part !== null}
					role="status"
					data-testid="preview-banner"
					data-hexes={Object.entries(preview.slots)
						.map(([k, v]) => `${k}:${v.hex}`)
						.join(',')}
				>
					<span>Previewing <b>{preview.label}</b>. Not saved yet.</span>
					<button type="button" class="btn sm" onclick={() => (preview = null)}>Stop</button>
				</p>
			{/if}
		</div>
	</div>

	<div class="panel" class:picking={picker !== null}>
		<!-- Swatch picker (round 2): fills the panel while open, the rest of the panel is hidden (see .picking). -->
		{#if picker?.mode === 'edit' && pickerSlot}
			<div class="pickhost" style:--pickerr-h={pickError ? `${pickErrH}px` : '0px'}>
				{#if pickError}
					<!-- The one place a refused pick is shown and announced (no page banner); pinned in view on a phone. -->
					<p
						class="banner bad pickerr"
						role="alert"
						data-testid="picker-error"
						bind:offsetHeight={pickErrH}
					>
						{pickError}
					</p>
				{/if}
				<SwatchPicker
					title={roleLabel(pickerSlot.key, pickerSlot, live.filaments)}
					family={pickerSlot.tpu ? 'tpu' : 'petg'}
					current={{ name: pickerSlot.name, material: pickerSlot.material, hex: pickerSlot.hex }}
					slotMaterial={pickerSlot.material}
					organizationId={ctx.view.build.organizationId}
					onpick={(v) => pickFilament(pickerSlot.key, v)}
					onclose={() => (picker = null)}
				/>
			</div>
		{:else if picker?.mode === 'new'}
			<div class="pickhost">
				<SwatchPicker
					title="Add a color"
					organizationId={ctx.view.build.organizationId}
					mode="new"
					onpick={(v) => addSlot(v)}
					onclose={() => (picker = null)}
				/>
			</div>
		{/if}
		{#if showStale}
			<div class="stalenote" role="status" data-testid="design-stale">
				<span>Plates and export are out of date for these colors.</span>
				<span class="stale-actions">
					<a
						class="btn sm go"
						href={resolve('/(app)/builds/[id]/files', { id: ctx.id })}
						data-testid="design-stale-review"
						>Review plates in Files <span class="btn-arrow" aria-hidden="true">→</span></a
					>
					<button
						type="button"
						class="btn sm ghost"
						data-testid="design-stale-dismiss"
						onclick={() => (dismissedKey = staleKey)}>Dismiss</button
					>
				</span>
			</div>
		{/if}
		<DesignActions
			{embedded}
			snapshot={ctx.view.model ? () => stage!.snapshot({ width: 800, height: 600 }) : undefined}
			picture={ctx.view.model
				? {
						// Transparent, no selection highlight; the picture trims and places the chair itself.
						shot: () => stage!.snapshot({ width: 2200, height: 1650, clean: true }),
						swatches: pictureSwatches
					}
				: undefined}
		/>
		<div
			class="ds-seg ds-seg--fill dw-tabs"
			role="tablist"
			aria-label="Design panel"
			tabindex="-1"
			onkeydown={tabKey}
			bind:offsetHeight={tabsH}
		>
			{#each tabs as t (t.id)}
				<button
					type="button"
					role="tab"
					id="tab-{t.id}"
					data-testid="design-tab-{t.id}"
					aria-selected={tab === t.id}
					aria-controls="tabpanel-{t.id}"
					tabindex={tab === t.id ? 0 : -1}
					onclick={() => setTab(t.id)}>{t.label}</button
				>
			{/each}
		</div>

		{#snippet moveHint()}
			<InfoTip label="About moving a part to another color">
				{#if part}
					Pick a slot in the part card to move {part.name}.
				{:else}
					{ctx.view.model
						? 'Tap a part in the 3D view, or pick one in the Parts tab,'
						: 'Pick a part from the list'} to move it to another color slot.
				{/if}
			</InfoTip>
		{/snippet}

		<div
			role="tabpanel"
			id="tabpanel-colors"
			aria-labelledby="tab-colors"
			hidden={tab !== 'colors'}
		>
			<div class="view">
				<button type="button" class="btn ghost sm step-aside" onclick={() => setTab('palettes')}
					>Try a palette <span class="btn-arrow" aria-hidden="true">→</span></button
				>
				<SlotPanel
					help={moveHint}
					view={live}
					{stats}
					activeRole={roleFilter}
					editingRole={picker?.mode === 'edit' ? picker.role : null}
					onfilter={(r) => {
						roleFilter = r;
						if (r) setTab('parts');
					}}
					onedit={(role) => openPicker({ mode: 'edit', role })}
					onadd={() => openPicker({ mode: 'new' })}
					announce={(m) => (announce = m)}
				/>
			</div>
		</div>

		<div
			role="tabpanel"
			id="tabpanel-palettes"
			aria-labelledby="tab-palettes"
			data-testid="palettes-drawer"
			hidden={tab !== 'palettes'}
		>
			{#if paletteSeen}
				<PalettePanel view={ctx.view} {preview} onpreview={(p) => (preview = p)} />
			{/if}
		</div>

		{#if hasOptions}
			<div
				class="optsTab"
				role="tabpanel"
				id="tabpanel-options"
				aria-labelledby="tab-options"
				data-testid="design-options"
				hidden={tab !== 'options'}
			>
				<div class="optstitle">
					<h2>Options</h2>
					<InfoTip label="About options"
						>Choose your parts first: switching an option updates the 3D view, the part list and the
						totals.</InfoTip
					>
				</div>
				<VariantChooser
					groups={ctx.view.variantGroups}
					choices={ctx.view.variantChoices}
					partNames={Object.fromEntries(ctx.view.allParts.map((p) => [p.slug, p.name]))}
					disabled={!ctx.canEdit}
					onselect={(group, option) => ctx.act(() => setVariant(ctx.id, group, option))}
				/>
			</div>
		{/if}

		<div
			class="partsTab"
			role="tabpanel"
			id="tabpanel-parts"
			aria-labelledby="tab-parts"
			hidden={tab !== 'parts'}
		>
			<PartList
				help={moveHint}
				view={live}
				{selected}
				{noPreview}
				bind:roleFilter
				visible={tab === 'parts'}
				canAddCustom={!embedded}
				showNotPrinting={ctx.view.build.kind === 'draft'}
				announce={(m) => (announce = m)}
				onselect={(slug) => {
					pick(slug, 'row');
					if (selected) stage?.focus(slug);
				}}
			/>
		</div>

		{#if !embedded && tab !== 'palettes'}
			<section class="step-next" aria-label="Next steps">
				<a
					class="btn go"
					href={resolve('/(app)/builds/[id]/files', { id: ctx.id })}
					data-testid="next-plates"
					>Next: Files &amp; export <span class="btn-arrow" aria-hidden="true">→</span></a
				>
			</section>
		{/if}
	</div>
</div>

<style>
	.design {
		--stageh: clamp(200px, 34vh, 320px);
		display: grid;
		gap: var(--sp-6);
		align-items: start;
	}
	.design.embedded {
		padding-bottom: calc(16px + var(--bottom-bar-h, 0px));
	}
	/* Phones: with the picker open the pinned chair shrinks to about 30% of the screen so the colors fit below it. */
	.design.pickopen {
		--stageh: clamp(170px, 30vh, 280px);
	}
	@media (prefers-reduced-motion: no-preference) and (max-width: 899px) {
		.stagebox {
			transition: height 0.2s ease;
		}
	}
	/* Phones: the stage is pinned right under the page's tab bar while the panel scrolls beneath. */
	.stagecol {
		position: sticky;
		top: var(--stick, 0px);
		z-index: 6;
		background: var(--paper);
		padding: 0 0 var(--sp-4);
	}
	.stagebox {
		position: relative;
		height: var(--stageh);
	}
	.panel {
		display: grid;
		gap: var(--sp-8);
		min-width: 0;
	}
	/* "Previewing X" sits on top of the stage so it never moves the layout; the viewer below keeps its touches. */
	.prev {
		position: absolute;
		top: 8px;
		left: 8px;
		right: 8px;
		z-index: 2;
		margin: 0;
		display: flex;
		gap: var(--sp-5);
		align-items: center;
		justify-content: space-between;
		padding: var(--sp-3) var(--sp-4) var(--sp-3) var(--sp-6);
		font-size: var(--fs-md);
		background: var(--card);
		border: 1px solid var(--accent);
		border-radius: var(--r-lg);
		box-shadow: var(--shadow-1);
		pointer-events: none;
	}
	.prev .btn {
		pointer-events: auto;
		flex: none;
	}
	.stalenote {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4) var(--sp-6);
		align-items: center;
		justify-content: space-between;
		padding: var(--sp-4) var(--sp-5);
		border-radius: var(--r-lg);
		background: var(--warn-soft);
		color: var(--warn);
		font-size: var(--fs-md);
		font-weight: 600;
		min-width: 0;
	}
	.stale-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
	/* The strip has no track of its own (.ds-seg), so once pinned it needs a surface: page colour
	   behind and a little around the pills, and a hairline under it so scrolled content ends cleanly. */
	.dw-tabs {
		position: sticky;
		top: calc(var(--stick, 0px) + var(--stageh) + 8px);
		z-index: 5;
		box-sizing: border-box;
		padding-block: var(--sp-2);
		background: var(--paper);
		box-shadow: 0 1px 0 var(--line);
	}
	@media (pointer: coarse) {
		.dw-tabs > button {
			min-height: 44px;
		}
	}
	/* Four tabs share the strip: tighter side padding so labels fit at 390 px. */
	.dw-tabs > button {
		padding-inline: var(--sp-3);
		min-width: 0;
	}
	.dw-tabs > button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	[role='tabpanel'],
	.view {
		display: grid;
		gap: var(--sp-8);
		min-width: 0;
	}
	[role='tabpanel'][hidden] {
		display: none;
	}
	/* The part chip floats over the bottom of the stage (above the credit line). Only its own box
	   takes pointer events, so canvas touches around it still pick and orbit. */
	.chipwrap {
		position: absolute;
		left: 8px;
		right: 8px;
		bottom: 26px;
		z-index: 3;
		display: flex;
		pointer-events: none;
	}
	.chipwrap > :global(*) {
		pointer-events: auto;
		flex: 1 1 auto;
	}
	.prev.low {
		top: 48px;
		right: 8px;
	}
	.optstitle {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.optstitle h2 {
		margin: 0;
	}
	/* Sticky offsets for the parts list: just under the (sticky) tab bar. */
	.partsTab {
		--pt: calc(var(--stick, 0px) + var(--stageh) + 8px + var(--tabsh, 52px));
	}
	/* Swatch picker: replaces the panel content while open. Phones: fills the area under the pinned stage. */
	.panel.picking > :global(:not(.pickhost)) {
		display: none;
	}
	.pickerr {
		margin: 0 0 var(--sp-3);
		flex: none;
	}
	/* Phones: the refusal stays pinned right under the pinned stage while the grid scrolls beneath it. */
	@media (max-width: 899px) {
		.pickerr {
			position: sticky;
			top: calc(var(--stick, 0px) + var(--stageh) + var(--sp-4));
			z-index: 5;
		}
	}
	/* Phones: the card grows with its content and the page scrolls (no fixed height, nothing overflows it). */
	.pickhost {
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
		/* The page can scroll past the picker, so its last row is never behind the build's bottom tab bar. */
		margin-bottom: var(--bottom-bar-h, 0px);
	}
	/* Desktop: fixed-viewport two panes. The stage fills the left, the panel scrolls on its own. */
	@media (min-width: 900px) {
		.design,
		.design.embedded {
			grid-template-columns: minmax(0, 1fr) minmax(340px, 460px);
			height: var(--fill, 70vh);
			padding-bottom: 0;
			align-items: stretch;
			gap: var(--sp-8);
		}
		.stagecol {
			position: static;
			background: none;
			padding: 0;
			min-height: 0;
			display: flex;
			flex-direction: column;
		}
		.stagebox {
			height: auto;
			flex: 1;
			min-height: 0;
		}
		.panel {
			display: flex;
			flex-direction: column;
			min-height: 0;
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 0 var(--sp-3) var(--sp-10) 0;
			scrollbar-gutter: stable;
		}
		.panel > * {
			flex: none;
		}
		.panel > .pickhost {
			flex: 1 1 auto;
			height: auto;
			margin-bottom: 0;
		}
		.panel.picking {
			overflow: hidden;
		}
		.dw-tabs {
			top: 0;
		}
		.partsTab {
			--pt: var(--tabsh, 52px);
		}
	}
</style>
