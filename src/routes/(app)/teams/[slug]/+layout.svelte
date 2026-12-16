<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Four or five tabs (no Members in a personal workspace) can outgrow a narrow phone, which
	// scrolls the bar inside itself, so show a fade at the edge that still has tabs behind it (same cue as the build's tab bar).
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
		{ label: 'Stats', href: resolve('/(app)/teams/[slug]/stats', { slug }) }
	]);
	// Builds is current only on its own path; Printers also on its sub-pages (one printer, add).
	const isCurrent = (href: string) => {
		const path = page.url.pathname;
		return path === href || (href.endsWith('/printers') && path.startsWith(href + '/'));
	};
</script>

<svelte:head><title>{data.team.name} · TMT Build Tracker</title></svelte:head>

<section class="stack">
	{#if notice}<div class="card" role="status" data-testid="team-notice">{notice}</div>{/if}
	<h1>{data.team.name}</h1>
	<p class="muted">{data.team.personal ? 'Just you' : `Team (${data.role})`}</p>
	<nav
		class="tabs team-tabs"
		class:fade-start={fadeStart}
		class:fade-end={fadeEnd}
		aria-label="Team sections"
		bind:this={nav}
		onscroll={measure}
	>
		{#each tabs as t (t.href)}
			<a href={t.href} aria-current={isCurrent(t.href) ? 'page' : undefined}>{t.label}</a>
		{/each}
	</nav>
	{@render children()}
</section>

<style>
	/* 360-400 px phones: tighter tabs so all four or five fit without scrolling. */
	@media (max-width: 400px) {
		.team-tabs {
			gap: 0;
		}
		.team-tabs a {
			padding-inline: var(--sp-4);
		}
	}
</style>
