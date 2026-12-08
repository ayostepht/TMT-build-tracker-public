<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Five tabs need ~390 px; a narrower phone scrolls the bar inside itself, so show a fade at the
	// edge that still has tabs behind it (same cue as the build's tab bar).
	let nav: HTMLElement | undefined = $state();
	let fadeStart = $state(false);
	let fadeEnd = $state(false);
	function measure() {
		if (!nav) return;
		fadeStart = nav.scrollLeft > 2;
		fadeEnd = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2;
	}
	$effect(() => {
		if (!nav) return;
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(nav);
		return () => ro.disconnect();
	});

	const slug = $derived(data.team.slug);
	/** After leaving or deleting a team, /workspace lands here with a fixed notice code. */
	const NOTICES: Record<string, string> = {
		left: 'You left the team.',
		deleted: 'The team was deleted.'
	};
	const notice = $derived(NOTICES[page.url.searchParams.get('notice') ?? ''] ?? null);
	const tabs = $derived([
		{ label: 'Builds', href: resolve('/(app)/teams/[slug]', { slug }) },
		...(data.team.personal
			? []
			: [{ label: 'Members', href: resolve('/(app)/teams/[slug]/members', { slug }) }]),
		{ label: 'Printers', href: resolve('/(app)/teams/[slug]/printers', { slug }) },
		{ label: 'Stats', href: resolve('/(app)/teams/[slug]/stats', { slug }) },
		{ label: 'Integrations', href: resolve('/(app)/teams/[slug]/integrations', { slug }) }
	]);
</script>

<svelte:head><title>{data.team.name} · TMT Build Tracker</title></svelte:head>

<section class="stack">
	{#if notice}<div class="card" role="status" data-testid="team-notice">{notice}</div>{/if}
	<div class="kicker">{data.team.personal ? 'Just you' : `Team (${data.role})`}</div>
	<h1>{data.team.name}</h1>
	<nav
		class="tabs team-tabs"
		class:fade-start={fadeStart}
		class:fade-end={fadeEnd}
		aria-label="Team sections"
		bind:this={nav}
		onscroll={measure}
	>
		{#each tabs as t (t.href)}
			<a href={t.href} aria-current={page.url.pathname === t.href ? 'page' : undefined}>{t.label}</a
			>
		{/each}
	</nav>
	{@render children()}
</section>

<style>
	/* 360-400 px phones: tighter tabs so all five fit without scrolling. */
	@media (max-width: 400px) {
		.team-tabs {
			gap: 0;
		}
		.team-tabs a {
			padding-inline: var(--sp-4);
		}
	}
</style>
