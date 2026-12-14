<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { groupParts, platePartProgress } from '#lib/domain/index.ts';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import PartRow from '#lib/components/PartRow.svelte';
	import PrinterHint from '#lib/components/PrinterHint.svelte';
	import PrintToolbar from '#lib/components/PrintToolbar.svelte';
	import PlateHead from '#lib/components/PlateHead.svelte';
	import PlateHistory from '#lib/components/PlateHistory.svelte';
	import NotPrintingGroup from '#lib/components/NotPrintingGroup.svelte';
	import PlanView from '#lib/components/PlanView.svelte';
	import PlanNextUp from '#lib/components/PlanNextUp.svelte';
	import { createPlanLive } from '#lib/components/plan-live.svelte.ts';

	const ctx = getBuildCtx();

	// `/print` used to be the plates view. Old bookmarks and links with its anchors go to `/files`.
	onMount(() => {
		const h = location.hash;
		if (h === '#plates' || h === '#export' || h === '#settings') {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(resolve('/(app)/builds/[id]/files', { id: ctx.id }) + h, { replaceState: true });
		}
	});
	type By = 'role' | 'section' | 'plate';
	const KEY = `tmt-ui:${ctx.id}`;

	// "Parts | Plan": the Plan view is only offered on builds of a workspace that has printers.
	type View = 'parts' | 'plan';
	let viewChoice = $state<View>('parts');
	let ovView = $state<View | null>(null);
	const planOffered = $derived(ctx.view.build.kind === 'build' && !!ctx.view.planPrinters?.length);
	const curView = $derived<View>(planOffered ? (ovView ?? viewChoice) : 'parts');
	// One live plan for the Plan view, the "Next up" strip and the "Next on" chips, so they never disagree.
	const live = createPlanLive(() => planOffered);

	let role = $state('all');
	// Planned-printer filter: 'all', 'none' (plates nobody planned) or a workspace printer id.
	let printerFilter = $state('all');
	// null = the reader never chose: Printed parts are hidden once the build is under way (some part
	// Printed), shown while nothing is printed yet. A choice is remembered per build on this device.
	let hideChoice = $state<boolean | null>(null);
	let by = $state<By>('plate');
	const underWay = $derived(
		ctx.view.parts.some((p) => ctx.view.state[p.slug]?.status === 'Printed')
	);
	const hidePrinted = $derived(hideChoice ?? underWay);

	// Remember the toolbar per build (localStorage can be blocked; render fine without it).
	try {
		const u = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		if (typeof u.role === 'string') role = u.role;
		if (typeof u.printer === 'string') printerFilter = u.printer;
		if (u.view === 'plan') viewChoice = 'plan';
		if (typeof u.hide === 'boolean') hideChoice = u.hide;
		if (['role', 'section', 'plate'].includes(u.group)) by = u.group;
	} catch {
		/* ignore */
	}

	// A #plate-N / #part-slug link (Activity feed) shows its target for this visit only: the
	// overrides below win over the saved toolbar, are never written to localStorage, and are
	// dropped as soon as the user touches the matching control.
	let ovBy = $state<By | null>(null);
	let ovRole = $state<string | null>(null);
	let ovHide = $state<boolean | null>(null);
	let flash = $state<string | null>(null);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;

	const curBy = $derived(ovBy ?? by);
	const curRole = $derived(ovRole ?? role);
	const curHide = $derived(ovHide ?? hidePrinted);

	async function followHash() {
		const m = /^#(plate|part)-(.+)$/.exec(location.hash);
		if (!m) return;
		let slug = m[2];
		try {
			slug = decodeURIComponent(slug);
		} catch {
			/* keep raw */
		}
		const id = `${m[1]}-${slug}`;
		if (m[1] === 'plate') {
			if (!/^\d+$/.test(slug) || !ctx.view.plates.some((p) => String(p.number) === slug)) return;
			ovBy = 'plate';
		} else if (!ctx.view.parts.some((p) => p.slug === slug)) return;
		ovView = 'parts';
		ovRole = 'all';
		ovHide = false;
		flash = null;
		await tick();
		const el = document.getElementById(id);
		if (!el) return;
		const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
		el.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
		flash = id;
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flash = null), 2000);
	}
	afterNavigate(() => void followHash());
	onMount(() => {
		const on = () => void followHash();
		window.addEventListener('hashchange', on);
		return () => {
			window.removeEventListener('hashchange', on);
			clearTimeout(flashTimer);
		};
	});

	$effect(() => {
		const v = JSON.stringify({
			role,
			hide: hideChoice ?? undefined,
			group: by,
			printer: printerFilter === 'all' ? undefined : printerFilter,
			view: viewChoice === 'plan' ? 'plan' : undefined
		});
		try {
			localStorage.setItem(KEY, v);
		} catch {
			/* ignore */
		}
	});

	const activeRole = $derived(
		curRole === 'all' || ctx.view.filaments.some((f) => f.key === curRole) ? curRole : 'all'
	);
	// Parts that became Printed during this visit (here, or live from another member) stay visible
	// with a "Printed just now" marker until a reload or until the Hide printed toggle is touched.
	const justPrinted = new SvelteSet<string>();
	const prevStatus: Record<string, string | undefined> = Object.fromEntries(
		ctx.view.parts.map((p) => [p.slug, ctx.view.state[p.slug]?.status])
	);
	$effect(() => {
		for (const p of ctx.view.parts) {
			// A part split over plates counts as Printed here once any of its plates is (that plate's row stays).
			const anyPlate = ctx.view.plates.some(
				(pl) => platePartProgress(ctx.view, pl.number, p.slug)?.status === 'Printed'
			);
			const s = anyPlate ? 'Printed' : ctx.view.state[p.slug]?.status;
			if (s === prevStatus[p.slug]) continue;
			prevStatus[p.slug] = s;
			if (s === 'Printed') justPrinted.add(p.slug);
			else justPrinted.delete(p.slug);
		}
	});
	// A printer that is gone (deleted, other workspace) filters nothing.
	const activePrinter = $derived(
		printerFilter === 'all' ||
			printerFilter === 'none' ||
			ctx.view.planPrinters?.some((p) => p.id === printerFilter)
			? printerFilter
			: 'all'
	);
	const onPlanFilter = (pl: { plannedPrinterId?: string | null }) =>
		activePrinter === 'all' ||
		(activePrinter === 'none' ? !pl.plannedPrinterId : pl.plannedPrinterId === activePrinter);
	const planSlugs = $derived(
		activePrinter === 'all'
			? null
			: new Set(ctx.view.plates.filter(onPlanFilter).flatMap((pl) => pl.parts))
	);
	const allGroups = $derived(
		groupParts(ctx.view, curBy, { role: activeRole, hidePrinted: curHide, keep: justPrinted })
	);
	const groups = $derived(
		!planSlugs
			? allGroups
			: curBy === 'plate'
				? allGroups.filter((g) => {
						const pl = ctx.view.plates.find((x) => String(x.number) === g.key);
						return pl ? onPlanFilter(pl) : activePrinter === 'none';
					})
				: allGroups
						.map((g) => ({ ...g, parts: g.parts.filter((p) => planSlugs.has(p.slug)) }))
						.filter((g) => g.parts.length)
	);
	// A part on several plates is listed in each plate group; only its first row takes the #part-slug
	// anchor (ids stay unique, a link scrolls to and opens one row).
	const seenBefore = (gi: number, slug: string) =>
		groups.slice(0, gi).some((g) => g.parts.some((p) => p.slug === slug));
	// Plate history: collapsed by default, one toggle per plate group (not part of the toolbar).
	let histOpen = $state<Record<string, boolean>>({});
	const histCount = (key: string) =>
		ctx.view.runs.filter((r) => String(r.plateNumber) === key).length;
	// "Next up" plate link: the same scroll-and-flash as an Activity #plate-N link.
	function jumpToPlate(n: number) {
		const h = `#plate-${n}`;
		if (location.hash === h) void followHash();
		else location.hash = h;
	}
	const pickRole = (k: string) => {
		role = k;
		ovRole = null;
	};
</script>

<svelte:head><title>Print · {ctx.view.build.name} · TMT Build Tracker</title></svelte:head>

<PrinterHint />

{#snippet viewSwitch()}
	<div class="ds-seg print-view-seg" role="group" aria-label="Print view">
		<button
			type="button"
			data-testid="print-view-parts"
			aria-pressed={curView === 'parts'}
			onclick={() => {
				viewChoice = 'parts';
				ovView = null;
			}}>Parts</button
		>
		<button
			type="button"
			data-testid="print-view-plan"
			aria-pressed={curView === 'plan'}
			onclick={() => {
				viewChoice = 'plan';
				ovView = null;
			}}>Plan</button
		>
	</div>
{/snippet}

{#if curView === 'plan'}
	{#if planOffered}<div class="print-plan-bar">{@render viewSwitch()}</div>{/if}
	<PlanView {live} onplate={jumpToPlate} />
{:else}
	<!-- One block, not grid items: the sticky toolbar needs a parent as tall as the list. -->
	<div class="pp">
		<PrintToolbar
			lead={planOffered ? viewSwitch : undefined}
			printer={activePrinter}
			onprinter={(v) => (printerFilter = v)}
			role={activeRole}
			hide={curHide}
			by={curBy}
			onrole={pickRole}
			onhide={(v) => {
				hideChoice = v;
				ovHide = null;
				justPrinted.clear();
			}}
			onby={(v) => {
				by = v;
				ovBy = null;
			}}
		/>
		{#if planOffered}
			<PlanNextUp
				{live}
				onplate={jumpToPlate}
				onmore={() => {
					viewChoice = 'plan';
					ovView = null;
				}}
			/>
		{/if}

		<div class="pg-list">
			{#each groups as g, gi (g.key)}
				{@const plNum = curBy === 'plate' && /^\d+$/.test(g.key) ? Number(g.key) : null}
				{@const pl = plNum != null ? ctx.view.plates.find((p) => p.number === plNum) : null}
				<section
					class="ds-rules pg"
					class:flash={flash !== null && flash === `plate-${g.key}`}
					id={plNum != null ? `plate-${g.key}` : undefined}
				>
					{#if pl}
						<PlateHead
							plate={pl}
							title={g.title}
							meta={g.meta}
							nextOn={planOffered ? (live.nextOn.get(pl.number) ?? null) : null}
							showPlan
							historyCount={histCount(g.key)}
							historyOpen={!!histOpen[g.key]}
							onhistory={() => (histOpen[g.key] = !histOpen[g.key])}
						/>
					{:else}
						<header class="ds-rules__head pg-head">
							<h2 class="pg-title">{g.title}</h2>
							<span class="ds-facts num">{g.meta}</span>
						</header>
					{/if}
					{#if pl && histOpen[g.key] && histCount(g.key)}
						<div class="ds-rules__sub" id="plate-history-{g.key}">
							<PlateHistory plateNumber={pl.number} />
						</div>
					{/if}
					{#each g.parts as p (p.slug)}
						<PartRow
							part={p}
							plateNumber={plNum}
							anchor={!seenBefore(gi, p.slug)}
							focus={flash === `part-${p.slug}` && !seenBefore(gi, p.slug)}
							justNow={curHide && justPrinted.has(p.slug)}
							plateHeader={curBy === 'plate'}
						/>
					{/each}
				</section>
			{:else}
				<div class="empty">Nothing left to show here. Everything in this filter is printed.</div>
			{/each}
		</div>

		<NotPrintingGroup />
	</div>
{/if}

<style>
	.pp {
		display: block;
		min-width: 0;
	}
	.print-view-seg {
		justify-self: start;
	}
	.print-plan-bar {
		margin: var(--sp-4) 0 var(--sp-6);
		display: flex;
	}
	.pg-list {
		display: grid;
		gap: var(--sp-5);
		margin-top: var(--sp-3);
	}
	.pg {
		scroll-margin-top: 120px;
	}
	.pg-title {
		font-size: var(--fs-lg);
	}
</style>
