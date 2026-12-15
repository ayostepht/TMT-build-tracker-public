<script lang="ts" module>
	import type { PickedFilament } from './SwatchPicker.svelte';
	/** A palette being previewed in the 3D view: role key → filament. Nothing is saved. */
	export type PalettePreview = { id: string; label: string; slots: Record<string, PickedFilament> };
</script>

<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { onMount, untrack } from 'svelte';
	import type { BuildView } from '#lib/domain/types.ts';
	import { setBuildDesign } from '#lib/client/api.ts';
	import { effectivePartRoles, paletteReset, sameFilament } from '#lib/domain/design.ts';
	import { stockKg } from '#lib/domain/accounting.ts';
	import { designSnapshot, type ApplyMode, type ApplyPreview } from '#lib/domain/design-apply.ts';
	import { startedSummary } from '#lib/domain/started.ts';
	import { localAct, type LocalResult } from './local-act.ts';
	import { offerDesignUndo } from '#lib/client/design-undo.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import StartedApplyDialog from '#lib/components/design/share/StartedApplyDialog.svelte';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import { toasts } from '#lib/components/toast.svelte.ts';
	import { isHex, normHex } from '#lib/domain/color.ts';
	import {
		HARMONIES,
		PALETTES,
		SLOTS,
		SLOT_LABEL,
		paletteSlots,
		paletteVariations,
		resolvePalette,
		type CatalogSwatches,
		type Harmony,
		type LockedTargets,
		type PaletteTargets,
		type ResolvedPalette,
		type SlotKey
	} from '#lib/domain/palettes.ts';
	import { loadCatalog, loadPreferredBrands, savePreferredBrands } from '#lib/client/swatches.ts';

	let {
		view,
		preview,
		onpreview
	}: {
		view: BuildView;
		preview: PalettePreview | null;
		onpreview: (p: PalettePreview | null) => void;
	} = $props();

	const ctx = getBuildCtx();
	const canEdit = $derived(view.canEdit);

	let catalog = $state<CatalogSwatches | null>(null);
	let failed = $state(false);
	/** Bumped by "Try again" to load the catalog once more. */
	let attempt = $state(0);
	let preferred = $state<string[]>([]);
	let busy = $state(false);
	// Both sections start closed; a preview already active at mount opens its own section.
	/** The "Build from your colors" disclosure; variations are only computed while it is open. */
	let genOpen = $state(untrack(() => !!preview?.id.startsWith('gen:')));
	let readyOpen = $state(untrack(() => PALETTES.some((p) => p.id === preview?.id)));
	/** Roving tabindex: the one card per list that is a tab stop (arrow keys move between cards). */
	let readyFocus = $state(0);
	let varFocus = $state(0);

	// Generator
	const QUICK = [
		'#e53935',
		'#fb8c00',
		'#fdd835',
		'#43a047',
		'#00acc1',
		'#1e88e5',
		'#3949ab',
		'#8e24aa',
		'#ec407a',
		'#6d4c41',
		'#546e7a',
		'#212121'
	];
	const PAGE_SIZE = 6;
	/** Order in which a quick color fills the Auto slots. */
	const FILL_ORDER: SlotKey[] = ['primary', 'accent', 'soft', 'tire'];
	/** What the tiles show and edit; `settled` follows it (debounced while dragging the picker). */
	let locked = $state<LockedTargets>({});
	let settled = $state<LockedTargets>({});
	let selected = $state<SlotKey | null>(null);
	let theme = $state<Harmony | 'all'>('all');
	let pages = $state(1);
	let settleTimer: ReturnType<typeof setTimeout> | undefined;

	function setLocked(next: LockedTargets, immediate = true) {
		locked = next;
		clearTimeout(settleTimer);
		if (immediate) settled = next;
		else settleTimer = setTimeout(() => (settled = next), 150);
	}
	function lockSlot(slot: SlotKey, hex: string, immediate = true) {
		setLocked({ ...locked, [slot]: normHex(hex) }, immediate);
	}
	function clearSlot(slot: SlotKey) {
		const next = { ...locked };
		delete next[slot];
		setLocked(next);
		if (selected === slot) selected = null;
	}
	/** A quick swatch fills the selected slot, else the next Auto one (Primary when all are set). */
	function quickPick(hex: string) {
		const slot = selected ?? FILL_ORDER.find((s) => !locked[s]) ?? 'primary';
		lockSlot(slot, hex);
		selected = null;
	}
	const currentHex = (slot: SlotKey): string | null => {
		const key = slotMap[slot];
		const h = key ? view.filaments.find((f) => f.key === key)?.hex : undefined;
		return h && isHex(h) ? normHex(h) : null;
	};

	onMount(() => {
		preferred = loadPreferredBrands();
		const p = view.filaments.find((f) => f.key === 'primary');
		if (p && isHex(p.hex)) setLocked({ primary: normHex(p.hex) });
		return () => clearTimeout(settleTimer);
	});

	$effect(() => {
		void attempt;
		failed = false;
		let live = true;
		loadCatalog(untrack(() => view.build.organizationId)).then(
			(c) => live && (catalog = c),
			() => live && (failed = true)
		);
		return () => (live = false);
	});

	const allBrands = $derived.by(() => {
		if (!catalog) return [];
		return [...new Set([...catalog.petg, ...catalog.tpu].map((t) => t[0]))].sort((a, b) =>
			a.localeCompare(b)
		);
	});

	function setPreferred(next: string[]) {
		preferred = next;
		savePreferredBrands(next);
	}

	const slotMap = $derived(paletteSlots(view.filaments));
	/**
	 * The ready-made palettes, matched against the catalog (CIEDE2000). Resolved one per task, so a
	 * phone never freezes for the whole batch: cards appear as they are ready (placeholders until then),
	 * and a changed brand preference replaces them one by one instead of blanking the list.
	 */
	let resolvedPremade = $state<Record<string, ResolvedPalette | undefined>>({});
	$effect(() => {
		const c = catalog;
		const brands = [...preferred];
		if (!c) {
			resolvedPremade = {};
			return;
		}
		let i = 0;
		let timer: ReturnType<typeof setTimeout>;
		const step = () => {
			const p = PALETTES[i++];
			if (!p) return;
			const r = resolvePalette(p.targets, c, { brands });
			resolvedPremade = { ...untrack(() => resolvedPremade), [p.id]: r };
			timer = setTimeout(step, 0);
		};
		timer = setTimeout(step, 0);
		return () => clearTimeout(timer);
	});

	// resolvePalette is CIEDE2000 over the catalog: remember results per targets and brand.
	let memo: Record<string, ResolvedPalette> = {};
	let memoSize = 0;
	function resolveMemo(c: CatalogSwatches, t: PaletteTargets): ResolvedPalette {
		const key = `${preferred.join('|')}#`;
		const k2 = `${key}|${SLOTS.map((s) => t[s]).join(',')}`;
		let r = memo[k2];
		if (!r) {
			if (memoSize > 300) {
				memo = {};
				memoSize = 0;
			}
			r = resolvePalette(t, c, { brands: preferred });
			memo[k2] = r;
			memoSize++;
		}
		return r;
	}

	const lockedHexes = $derived(FILL_ORDER.map((s) => settled[s]).filter((h): h is string => !!h));
	const lockedSlots = $derived(FILL_ORDER.filter((s) => settled[s]));
	const variations = $derived.by(() => {
		const c = catalog;
		if (!c || !(genOpen || untrack(() => preview?.id.startsWith('gen:')))) return null;
		const harmonies = theme === 'all' ? undefined : [theme];
		const want = PAGE_SIZE * pages;
		const all = paletteVariations(settled, want + 1, 0, harmonies);
		return {
			hasMore: all.length > want,
			items: all.slice(0, want).map((v) => ({
				...v,
				label: v.label,
				full: lockedHexes.length ? `${v.label} · ${lockedHexes.join(' + ')}` : v.label,
				resolved: resolveMemo(c, v.targets)
			}))
		};
	});

	function previewOf(id: string, label: string, r: ResolvedPalette): PalettePreview {
		const slots: Record<string, PickedFilament> = {};
		for (const s of SLOTS) {
			const key = slotMap[s];
			const m = r[s];
			if (key && m) slots[key] = { name: m.name, material: m.material, hex: m.hex };
		}
		return { id, label, slots };
	}

	// A previewed palette follows its inputs: locked colors, brand (generated) and the preferred
	// brand (ready-made). The locked colors settle debounced, so dragging the picker stays smooth.
	// A previewed variation that no longer exists (theme changed) stops the preview.
	$effect(() => {
		const cur = preview;
		if (!cur) return;
		let next: PalettePreview | null = null;
		if (cur.id.startsWith('gen:')) {
			if (!variations) return;
			const v = variations.items.find((x) => `gen:${x.id}` === cur.id);
			if (!v) {
				untrack(() => onpreview(null));
				return;
			}
			next = previewOf(cur.id, v.full, v.resolved);
		} else {
			const r = resolvedPremade[cur.id];
			if (r) next = previewOf(cur.id, cur.label, r);
		}
		if (
			!next ||
			(next.label === cur.label && JSON.stringify(next.slots) === JSON.stringify(cur.slots))
		)
			return;
		const n = next;
		const timer = setTimeout(
			() => {
				if (untrack(() => preview?.id) === n.id) onpreview(n);
			},
			cur.id.startsWith('gen:') ? 150 : 0
		);
		return () => clearTimeout(timer);
	});
	const togglePreview = (id: string, label: string, r: ResolvedPalette) =>
		onpreview(preview?.id === id ? null : previewOf(id, label, r));

	/** What applying a palette does to part-level changes: unlocked parts go back to their kit slot, locked ones stay. */
	const plan = $derived(paletteReset(view));
	const planNote = $derived.by(() => {
		const n = plan.reset.length;
		const m = plan.kept.length;
		const bits = [
			...(n ? [`Resets ${n} part ${n === 1 ? 'change' : 'changes'}`] : []),
			...(m ? [`${m} locked kept`] : [])
		];
		return bits.join(' · ');
	});

	/** A started build asks first: this is the palette waiting for the answer. */
	let asking = $state<PalettePreview | null>(null);

	/**
	 * The server's sentence for a refused apply, kept with the preview it belongs to: the preview stays
	 * up (nothing was applied), the sentence shows in the Apply bar and goes when another preview opens.
	 */
	let refused = $state<{ id: string; text: string } | null>(null);
	const refusal = $derived(refused && refused.id === preview?.id ? refused.text : null);

	/** What applying the palette changes, for the started-build dialog (computed here, nothing to ask the server). */
	function askPreview(next: PalettePreview): ApplyPreview {
		const changes = view.filaments.filter(
			(f) => next.slots[f.key] && !sameFilament(f, next.slots[f.key])
		);
		return {
			changes: changes.map((f) => ({ key: f.key, ...next.slots[f.key] })),
			skipped: [],
			keptStock: changes
				.filter((f) => stockKg(f) > 0)
				.map((f) => ({
					role: f.key,
					name: next.slots[f.key].name,
					was: f.name,
					spools: stockKg(f)
				})),
			started: view.started,
			summary: startedSummary(view.started),
			fullBlocked: null
		};
	}

	/** Apply: on a started build only after the dialog's answer (colors only, or also reset part slots). */
	function apply(next: PalettePreview) {
		if (view.started.started) asking = next;
		else void commit(next, true);
	}

	async function chooseMode(next: PalettePreview, mode: ApplyMode) {
		const r = await commit(next, mode === 'full');
		// The dialog stays open and speaks (role="alert"); the page banner never hears of it.
		if (!r.ok) throw new Error(r.error);
		asking = null;
	}

	/**
	 * Commit the palette currently shown in the 3D preview. `reset`: one call with colors, part reset and
	 * locked parts kept (a started build also sends `confirm`); without it only the filaments change.
	 */
	async function commit(next: PalettePreview, reset: boolean): Promise<LocalResult> {
		const label = next.label;
		const started = view.started.started;
		const snapshot = designSnapshot(view);
		const before = view.filaments
			.filter((f) => next.slots[f.key])
			.map((f) => ({ key: f.key, name: f.name, material: f.material, hex: f.hex }));
		if (!before.length) return fail(next, 'This build has no slots a palette can fill.');
		const beforeRoles = effectivePartRoles(view);
		const beforeKeys = new Set(view.filaments.map((f) => f.key));
		const slots = Object.fromEntries(
			Object.entries(next.slots).map(([k, v]) => [
				k,
				{ name: v.name, material: v.material, hex: v.hex }
			])
		);
		busy = true;
		refused = null;
		onpreview(next); // keep showing it until the saved view arrives
		// Not `ctx.act`: a refusal is told once, in the Apply bar or the dialog, not also by the page banner.
		const r = await localAct(ctx, () =>
			setBuildDesign(ctx.id, {
				palette: { label, slots, ...(reset ? { reset: true } : {}) },
				...(reset && started ? { confirm: true } : {})
			})
		);
		busy = false;
		if (!r.ok) return fail(next, r.error);
		onpreview(null);
		if (started) {
			offerDesignUndo(`Applied ${label}`, ctx.id, snapshot, () => ctx.refresh());
			return r;
		}
		// Locked parts may have moved to slots added for them: Undo takes those away again.
		const added = ctx.view.filaments.map((f) => f.key).filter((k) => !beforeKeys.has(k));
		toasts.push(`Applied ${label}`, {
			label: 'Undo',
			run: async () => {
				const undone = await localAct(ctx, () =>
					setBuildDesign(ctx.id, {
						palette: {
							label: 'previous',
							slots: Object.fromEntries(
								before.map((b) => [b.key, { name: b.name, material: b.material, hex: b.hex }])
							)
						},
						partRoles: beforeRoles,
						...(added.length ? { removeRoles: added } : {})
					})
				);
				// A refused Undo is told where the maker just was (the toast), once: not in the page banner.
				if (!undone.ok) toasts.push(undone.error, undefined, 8000);
			}
		});
		return r;
	}

	/**
	 * A refused apply: nothing changed, so the preview stays as it was before Apply. Without a dialog
	 * (not started) the sentence shows in the Apply bar; a started build's dialog shows it itself.
	 */
	function fail(next: PalettePreview, error: string): LocalResult {
		if (!view.started.started) refused = { id: next.id, text: error };
		return { ok: false, error };
	}

	const missing = $derived(SLOTS.filter((s) => !slotMap[s]));

	const cancel = () => onpreview(null);

	/** The previewed palette's filaments per role, for the action bar. */
	const previewRows = $derived.by(() => {
		if (!preview) return [];
		return SLOTS.map((s) => {
			const key = slotMap[s];
			const f = key ? preview.slots[key] : undefined;
			return f ? { slot: s, name: f.name, hex: f.hex } : null;
		}).filter((x): x is { slot: SlotKey; name: string; hex: string } => !!x);
	});

	/** Arrow keys / Home / End move between the cards of one list (roving tabindex). */
	function rove(e: KeyboardEvent, setFocus: (i: number) => void) {
		const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
		if (!keys.includes(e.key)) return;
		const cards = [
			...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-card]')
		];
		const at = cards.indexOf(document.activeElement as HTMLElement);
		if (at < 0) return;
		e.preventDefault();
		const to =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? cards.length - 1
					: Math.min(
							cards.length - 1,
							Math.max(0, at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1))
						);
		setFocus(to);
		cards[to].focus();
	}

	// The Apply / Cancel bar is a second fixed layer above the build's bottom tab bar on phones. Publish
	// its real height as --palette-bar-h on the root so the phone scroll padding (app.css, "phone shell")
	// keeps scrolled-to and focused targets above both bars. Follows wrapping, text size and safe area;
	// removed when the bar goes away or the panel unmounts.
	let barEl = $state<HTMLElement | null>(null);
	$effect(() => {
		const el = barEl;
		if (!el) return;
		const root = document.documentElement;
		const publish = () => root.style.setProperty('--palette-bar-h', `${el.offsetHeight}px`);
		publish();
		const ro = new ResizeObserver(publish);
		ro.observe(el);
		return () => {
			ro.disconnect();
			root.style.removeProperty('--palette-bar-h');
		};
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
	class="pal"
	aria-label="Palettes"
	onkeydown={(e) => {
		if (e.key === 'Escape' && preview && !busy) cancel();
	}}
>
	<div class="phead">
		<div class="pal-title">
			<h2>Palettes</h2>
			<InfoTip label="About palettes"
				>Tap a palette to preview it in 3D; nothing is saved until you apply.</InfoTip
			>
		</div>
		<details class="brandpick" data-testid="brand-pref">
			<summary
				aria-label="Preferred brands: {preferred.length ? preferred.join(', ') : 'Any brand'}"
			>
				<span class="muted">Prefer brand</span>
				<b
					>{preferred.length === 0
						? 'Any brand'
						: preferred.length === 1
							? preferred[0]
							: `${preferred[0]} +${preferred.length - 1}`}</b
				>
				<span class="bp-caret" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
			</summary>
			<div class="bpop" role="group" aria-label="Preferred brands">
				<button
					type="button"
					class="ds-badge pp-chip"
					aria-pressed={preferred.length === 0}
					onclick={() => setPreferred([])}>Any brand</button
				>
				<ul>
					{#each allBrands as b (b)}
						<li>
							<label>
								<input
									type="checkbox"
									checked={preferred.includes(b)}
									onchange={(e) =>
										setPreferred(
											e.currentTarget.checked ? [...preferred, b] : preferred.filter((x) => x !== b)
										)}
								/>
								{b}
							</label>
						</li>
					{/each}
				</ul>
			</div>
		</details>
	</div>
	{#if missing.length}
		<p class="muted intro">
			This build has no {missing.map((m) => SLOT_LABEL[m]).join(', ')} slot.
		</p>
	{/if}
	{#if failed}
		<p class="muted" role="alert">The filament catalog could not be loaded.</p>
		<button type="button" class="btn sm" data-testid="catalog-retry" onclick={() => attempt++}
			>Try again</button
		>
	{:else if !catalog}
		<p class="muted">Loading the filament catalog…</p>
	{:else}
		<details class="gen" data-testid="readymade-toggle" bind:open={readyOpen}>
			<summary>
				<span
					><span class="gen-caret" aria-hidden="true"><Icon name="chevron" size={14} /></span
					>Ready-made palettes</span
				>
				<span class="muted small">{PALETTES.length} curated sets</span>
			</summary>
			<div class="readybody">
				<div
					class="list"
					role="group"
					aria-label="Ready-made palettes"
					onkeydown={(e) => rove(e, (i) => (readyFocus = i))}
				>
					{#each PALETTES as p, i (p.id)}
						{@const r = resolvedPremade[p.id]}
						{#if !r}
							<div class="pcard pending" aria-hidden="true" data-testid="palette-pending">
								<span class="pname"><b>{p.name}</b></span>
								<span class="dots"
									>{#each SLOTS as s (s)}<span class="dotw"><span class="pdot"></span></span
										>{/each}</span
								>
							</div>
						{:else}
							{@render card(
								p.id,
								p.name,
								p.name,
								r,
								p.targets,
								[],
								i === readyFocus,
								() => (readyFocus = i),
								{
									'data-palette': p.id
								}
							)}
						{/if}
					{/each}
				</div>
			</div>
		</details>

		<details class="gen" data-testid="generator-toggle" bind:open={genOpen}>
			<summary>
				<span
					><span class="gen-caret" aria-hidden="true"><Icon name="chevron" size={14} /></span>Build
					from your colors</span
				>
				<span class="muted small">Pick colors, fill the rest</span>
			</summary>
			{#if variations}
				<div class="genbody" data-testid="generator">
					<div class="yours" role="group" aria-label="Your colors">
						<div class="ptiles">
							{#each FILL_ORDER as s (s)}
								{@const hexv = locked[s]}
								{@const cur = currentHex(s)}
								<div class="ptile" class:locked={!!hexv} class:sel={selected === s} data-slot={s}>
									<button
										type="button"
										class="tsel"
										aria-pressed={selected === s}
										aria-label="{SLOT_LABEL[s]} slot: {hexv ??
											'Auto'}. Select it to fill it with the next quick color"
										onclick={() => (selected = selected === s ? null : s)}
									>
										<span
											class="tdot"
											class:auto={!hexv}
											class:tpu={s === 'soft' || s === 'tire'}
											style={hexv ? `background-color:${hexv}` : ''}
											aria-hidden="true"
										></span>
										<span class="tname">
											<b>{SLOT_LABEL[s]}</b>
											<span class="muted small">{hexv ?? 'Auto'}</span>
										</span>
									</button>
									<div class="tctl">
										<input
											type="color"
											aria-label="{SLOT_LABEL[s]} color"
											value={hexv ?? cur ?? '#808080'}
											oninput={(e) => lockSlot(s, e.currentTarget.value, false)}
											onchange={(e) => lockSlot(s, e.currentTarget.value)}
										/>
										<input
											type="text"
											class="hexin"
											aria-label="{SLOT_LABEL[s]} hex"
											placeholder="Auto"
											maxlength="7"
											value={hexv ?? ''}
											onchange={(e) => {
												const raw = e.currentTarget.value.trim();
												if (!raw) clearSlot(s);
												else if (isHex(normHex(raw))) lockSlot(s, raw);
												else e.currentTarget.value = hexv ?? '';
											}}
										/>
										<button
											type="button"
											class="ibtn"
											disabled={!cur || cur === hexv}
											aria-label="Use current {SLOT_LABEL[s]} filament color"
											title={cur ? `Lock to this build's ${cur}` : 'This build has no such slot'}
											onclick={() => cur && lockSlot(s, cur)}
											><Icon name="reset" size={18} /></button
										>
										<button
											type="button"
											class="ibtn"
											disabled={!hexv}
											aria-label="Clear {SLOT_LABEL[s]} (back to Auto)"
											onclick={() => clearSlot(s)}><Icon name="close" size={18} /></button
										>
									</div>
								</div>
							{/each}
						</div>
					</div>
					<div class="quick" role="group" aria-label="Quick colors">
						{#each QUICK as q (q)}
							<button
								type="button"
								class="qs"
								class:on={FILL_ORDER.some((s) => locked[s] === q)}
								aria-label="Color {q}"
								title={selected ? `Fill ${SLOT_LABEL[selected]}` : 'Fill the next Auto slot'}
								onclick={() => quickPick(q)}><span style="background-color:{q}"></span></button
							>
						{/each}
					</div>
					<div class="chips themes" role="group" aria-label="Theme">
						<button
							type="button"
							class="ds-badge pp-chip"
							aria-pressed={theme === 'all'}
							title="Variations across every theme"
							onclick={() => {
								theme = 'all';
								pages = 1;
							}}>All themes</button
						>
						{#each HARMONIES as h (h.id)}
							<button
								type="button"
								class="ds-badge pp-chip"
								aria-pressed={theme === h.id}
								title={h.hint}
								onclick={() => {
									theme = h.id;
									pages = 1;
								}}>{h.label}</button
							>
						{/each}
					</div>

					<div class="vtitle">
						<h3>Variations</h3>
						<InfoTip label="About variations"
							>{lockedSlots.length
								? `Your ${lockedSlots.map((s) => SLOT_LABEL[s]).join(', ')}; the rest auto-filled.`
								: 'All colors auto-filled.'}</InfoTip
						>
					</div>
					<div
						class="list"
						role="group"
						aria-label="Variations"
						data-testid="variations"
						onkeydown={(e) => rove(e, (i) => (varFocus = i))}
					>
						{#each variations.items as v, i (v.id)}
							{@render card(
								`gen:${v.id}`,
								v.full,
								v.label,
								v.resolved,
								v.targets,
								lockedSlots,
								i === varFocus,
								() => (varFocus = i),
								{ 'data-variation': v.id }
							)}
						{/each}
					</div>
					{#if variations.hasMore}
						<div>
							<button type="button" class="btn sm morebtn" onclick={() => pages++}
								>More variations</button
							>
						</div>
					{:else if !variations.items.length}
						<p class="muted">No variations for these colors.</p>
					{/if}
				</div>
			{/if}
		</details>
	{/if}

	{#if asking}
		{@const picked = asking}
		<StartedApplyDialog
			load={async () => askPreview(picked)}
			onchoose={(mode) => chooseMode(picked, mode)}
			oncancel={() => (asking = null)}
			title="This build has started printing"
			colorsText="Apply palette colors; keep part slots. Plates, print files, progress, logs, spools and part color changes stay as they are."
			colorsButton="Apply palette colors"
			fullTitle="Colors and part slots"
			fullText="Also sends every unlocked part back to its kit slot; locked parts keep their color. Plates will need re-arranging."
			fullButton="Apply and reset part slots"
		/>
	{/if}

	{#if preview}
		<div
			class="pbar"
			bind:this={barEl}
			role="region"
			aria-label="Palette preview"
			data-testid="palette-bar"
		>
			{#if refusal}
				<!-- The one place a refused apply is shown and announced (no page banner), on its own row of the Apply bar. -->
				<p class="perr" role="alert" data-testid="palette-error">{refusal}</p>
			{/if}
			<div class="binfo">
				<p class="bt" role="status">
					<span class="muted small">Previewing</span>
					<b>{preview.label}</b>
				</p>
				{#if planNote}
					<p class="muted small pnote" data-testid="palette-reset-note">{planNote}</p>
				{/if}
				<!-- While a refusal is shown the list gives way to it, so the bar keeps its height. -->
				<ul class="brows" class:gone={!!refusal} aria-label="Filaments in this palette">
					{#each previewRows as row (row.slot)}
						<li title="{SLOT_LABEL[row.slot]}: {row.name}">
							<span
								class="bd"
								class:tpu={row.slot === 'soft' || row.slot === 'tire'}
								style="background-color:{row.hex}"
							></span>
							<span class="sr">{SLOT_LABEL[row.slot]}: </span><span class="bn">{row.name}</span>
						</li>
					{/each}
				</ul>
			</div>
			<div class="bacts">
				<button type="button" class="btn" disabled={busy} onclick={cancel}>Cancel</button>
				{#if canEdit}
					<button type="button" class="btn primary" disabled={busy} onclick={() => apply(preview!)}>
						Apply
					</button>
				{/if}
			</div>
		</div>
	{/if}
</section>

{#snippet card(
	id: string,
	label: string,
	name: string,
	r: ResolvedPalette,
	targets: PaletteTargets,
	yours: SlotKey[],
	tab: boolean,
	onfocus: () => void,
	hook: Record<string, string>
)}
	<button
		type="button"
		class="pcard"
		class:on={preview?.id === id}
		aria-pressed={preview?.id === id}
		tabindex={tab ? 0 : -1}
		data-card
		{...hook}
		{onfocus}
		onclick={() => togglePreview(id, label, r)}
	>
		<span class="pname"
			>{#if preview?.id === id}<span class="pname-on" aria-hidden="true"
					><Icon name="check" size={14} /></span
				>{/if}<b>{name}</b></span
		>
		<span class="dots">
			{#each SLOTS as s (s)}
				{@const m = r[s as SlotKey]}
				<span
					class="dotw"
					title={m
						? `${SLOT_LABEL[s]}: ${m.name}${yours.includes(s) ? ' (your color)' : ''}${m.relaxed && m.relaxedReason ? `. ${m.relaxedReason}` : ''}`
						: ''}
				>
					<span
						class="pdot"
						class:tpu={s === 'soft' || s === 'tire'}
						class:relaxed={m?.relaxed}
						style="background-color:{m?.hex ?? targets[s]}"
						aria-hidden="true"
					></span>
					{#if yours.includes(s)}
						<span class="mine" data-testid="yours-{s}" aria-hidden="true">
							<svg viewBox="0 0 16 16" width="8" height="8">
								<path
									fill="currentColor"
									d="M8 1a3.5 3.5 0 0 0-3.5 3.5V6H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-.5V4.5A3.5 3.5 0 0 0 8 1m-2 5V4.5a2 2 0 1 1 4 0V6z"
								/>
							</svg>
						</span>
					{/if}
					<span class="sr-only">
						{SLOT_LABEL[s]}{yours.includes(s) ? ' (your color)' : ''}:
						<span class="nm">{m?.name ?? 'No match'}</span>
						{#if m?.relaxed && m.relaxedReason}
							<span data-testid="relaxed-note">{m.relaxedReason}</span>
						{/if}
					</span>
				</span>
			{/each}
		</span>
	</button>
{/snippet}

<style>
	.pal {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
	}
	.pal-title,
	.vtitle {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.phead {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--sp-4);
		flex-wrap: wrap;
	}
	h2,
	h3 {
		margin: 0;
	}
	h3 {
		font-size: var(--fs-base);
	}
	.intro {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.brandpick {
		position: relative;
		font-size: var(--fs-sm);
	}
	.brandpick summary {
		display: flex;
		gap: var(--sp-3);
		align-items: center;
		cursor: pointer;
		min-height: 36px;
		padding: 0 var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		list-style: none;
		max-width: 100%;
	}
	.brandpick summary::-webkit-details-marker {
		display: none;
	}
	.bp-caret {
		display: inline-flex;
		color: var(--muted);
	}
	.brandpick summary b {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 160px;
	}
	.bpop {
		position: absolute;
		right: 0;
		z-index: 20;
		margin-top: var(--sp-2);
		width: min(280px, calc(100vw - 32px));
		display: grid;
		gap: var(--sp-4);
		padding: var(--sp-5);
		background: var(--card);
		border: 1px solid var(--line);
		border-radius: var(--r-xl);
		box-shadow: var(--shadow-2);
	}
	.bpop ul {
		list-style: none;
		margin: 0;
		padding: 0;
		max-height: 260px;
		overflow-y: auto;
		display: grid;
	}
	.bpop label {
		display: flex;
		gap: var(--sp-4);
		align-items: center;
		min-height: 44px;
		cursor: pointer;
	}
	.bpop .pp-chip {
		justify-self: start;
		cursor: pointer;
		min-height: 36px;
	}

	/* ---- palette cards ---- */
	.list {
		display: grid;
		gap: var(--sp-4);
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 180px), 1fr));
	}
	.pcard.pending {
		opacity: 0.55;
		pointer-events: none;
	}
	.pcard {
		display: grid;
		gap: var(--sp-4);
		align-content: space-between;
		text-align: left;
		min-height: 64px;
		padding: var(--sp-5) var(--sp-6);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		color: inherit;
		font: inherit;
		cursor: pointer;
		min-width: 0;
	}
	.pcard:hover {
		border-color: var(--muted);
	}
	.pcard.on {
		border-color: var(--accent);
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.pname {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
		min-width: 0;
		font-size: var(--fs-md);
		line-height: 1.25;
	}
	.pname-on {
		display: inline-flex;
		flex: none;
		color: var(--accent);
	}
	.pname b {
		flex: 1;
		min-width: 0;
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dots {
		display: flex;
		gap: var(--sp-3);
	}
	.dotw {
		position: relative;
		display: inline-flex;
	}
	.pdot {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		border: 2px solid var(--line);
		box-shadow: var(--ring-swatch);
		flex: none;
	}
	.pdot.relaxed {
		border-style: dashed;
		border-color: var(--muted);
	}
	.pdot.tpu,
	.bd.tpu {
		background-image: repeating-linear-gradient(
			45deg,
			var(--tpu-stripe) 0 3px,
			transparent 3px 7px
		) !important;
	}
	.mine {
		position: absolute;
		right: -3px;
		bottom: -3px;
		display: grid;
		place-items: center;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		background: var(--card);
		border: 1px solid var(--line);
		color: var(--ink);
	}
	.small {
		font-size: var(--fs-xs);
	}

	/* phone: one compact row per palette */
	@media (max-width: 760px) {
		.list {
			grid-template-columns: 1fr;
			gap: var(--sp-3);
		}
		.pcard {
			grid-template-columns: minmax(0, 1fr) auto;
			align-items: center;
			min-height: 48px;
			padding: var(--sp-3) var(--sp-6);
		}
		.brandpick summary {
			min-height: 44px;
		}
	}

	/* ---- generator ---- */
	.gen {
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
	}
	.gen > summary {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
		flex-wrap: wrap;
		min-height: 44px;
		padding: var(--sp-5) var(--sp-6);
		cursor: pointer;
		font-weight: 600;
		list-style: none;
	}
	.gen > summary::-webkit-details-marker {
		display: none;
	}
	.gen-caret {
		display: inline-flex;
		vertical-align: middle;
		margin-right: var(--sp-3);
		color: var(--muted);
	}
	.gen[open] > summary .gen-caret {
		transform: rotate(90deg);
	}
	.gen > summary > span:first-child {
		flex: 1;
	}
	.readybody {
		padding: 0 var(--sp-6) var(--sp-6);
	}
	.genbody {
		display: grid;
		gap: var(--sp-5);
		padding: 0 var(--sp-6) var(--sp-6);
	}
	.yours {
		display: grid;
		gap: var(--sp-3);
	}
	.ptiles {
		display: grid;
		gap: var(--sp-3);
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
	}
	.ptile {
		background: var(--card);
		display: flex;
		gap: var(--sp-3);
		align-items: center;
		flex-wrap: wrap;
		padding: var(--sp-2) var(--sp-4);
		border: 1px dashed var(--line);
		border-radius: var(--r-lg);
		min-width: 0;
	}
	.ptile.locked {
		border-style: solid;
	}
	.ptile.sel {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	.tsel {
		display: flex;
		gap: var(--sp-4);
		align-items: center;
		background: none;
		border: 0;
		padding: 0;
		text-align: left;
		color: inherit;
		font: inherit;
		min-height: 44px;
		flex: 1 1 96px;
		min-width: 0;
	}
	.tdot {
		width: 22px;
		height: 22px;
		border-radius: 50%;
		flex: none;
		border: 2px solid var(--line);
		box-shadow: var(--ring-swatch);
	}
	.tdot.auto {
		background: repeating-linear-gradient(45deg, var(--line) 0 3px, transparent 3px 7px);
	}
	.tdot.tpu:not(.auto) {
		background-image: repeating-linear-gradient(
			45deg,
			var(--tpu-stripe) 0 3px,
			transparent 3px 7px
		);
	}
	.tname {
		display: grid;
		line-height: 1.2;
		min-width: 0;
		font-size: var(--fs-sm);
	}
	.tctl {
		display: flex;
		gap: var(--sp-2);
		align-items: center;
		flex: 0 1 auto;
	}
	.tctl input[type='color'] {
		width: 44px;
		height: 44px;
		padding: var(--sp-1);
		flex: none;
	}
	.hexin {
		width: 78px;
		min-height: 44px;
		font-family: var(--f-mono);
		font-size: var(--fs-sm);
	}
	.ibtn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 44px;
		flex: none;
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: none;
		color: inherit;
		font-size: var(--fs-lg);
		line-height: 1;
	}
	.ibtn:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.quick {
		display: flex;
		gap: 0;
		flex-wrap: wrap;
	}
	.qs {
		width: 36px;
		height: 36px;
		padding: 0;
		border: 0;
		background: none;
		display: grid;
		place-items: center;
	}
	.qs span {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 2px solid var(--line);
	}
	.qs.on span {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	.themes .pp-chip {
		cursor: pointer;
		min-height: 36px;
	}
	.morebtn {
		min-height: 36px;
	}
	@media (max-width: 760px) {
		.qs {
			width: 44px;
			height: 44px;
		}
		.themes {
			flex-wrap: nowrap;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			padding-bottom: var(--sp-2);
		}
		.themes .pp-chip {
			flex: none;
			min-height: 44px;
		}
		.morebtn {
			min-height: 44px;
		}
		.hexin {
			width: 70px;
		}
	}

	/* ---- sticky Apply / Cancel bar ---- */
	.pbar {
		position: sticky;
		bottom: var(--bottom-bar-h, 0px);
		z-index: 15;
		display: flex;
		gap: var(--sp-5);
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		padding: 8px 12px calc(8px + env(safe-area-inset-bottom));
		background: var(--card);
		border: 1px solid var(--accent);
		border-radius: var(--r-xl);
		box-shadow: var(--shadow-sheet);
	}
	.binfo {
		display: grid;
		gap: var(--sp-1);
		min-width: 0;
		flex: 1 1 180px;
	}
	.pnote {
		margin: 0;
	}
	.perr {
		flex: 1 0 100%;
		min-width: 0;
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--bad);
		overflow-wrap: anywhere;
	}
	.bt {
		margin: 0;
		display: flex;
		gap: var(--sp-3);
		align-items: baseline;
		min-width: 0;
	}
	.bt b {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.brows {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0 var(--sp-5);
		font-size: var(--fs-xs);
	}
	.brows.gone {
		display: none;
	}
	.brows li {
		display: flex;
		gap: var(--sp-3);
		align-items: center;
		min-width: 0;
	}
	.bd {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		flex: none;
		border: 1px solid var(--line);
	}
	.bn {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		line-height: 1.25;
		overflow-wrap: anywhere;
	}
	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	@media (max-width: 760px) {
		.brows {
			display: none;
		}
		.binfo {
			flex-basis: 120px;
		}
	}
	.bacts {
		display: flex;
		gap: var(--sp-4);
	}
	.bacts .btn {
		min-height: 44px;
		min-width: 88px;
	}
</style>
