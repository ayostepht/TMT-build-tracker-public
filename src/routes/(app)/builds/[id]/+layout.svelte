<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { subscribeBuild } from '#lib/client/live.ts';
	import { BuildCtx, setBuildCtx } from '#lib/components/build-context.svelte.ts';
	import BuildHeader from '#lib/components/BuildHeader.svelte';
	import DraftHeader from '#lib/components/DraftHeader.svelte';
	import TabBar from '#lib/components/TabBar.svelte';
	import { toasts } from '#lib/components/toast.svelte.ts';
	import GuideViewer from '#lib/components/GuideViewer.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const ctx = new BuildCtx(untrack(() => data.view));
	setBuildCtx(ctx);

	// A fresh load (invalidateAll, reload) replaces our copy. Only when the loaded view is a
	// different object: SvelteKit hands the layout a new `data` object on every child
	// navigation, and re-assigning the same (by now stale) view would undo live updates.
	let loaded = untrack(() => data.view);
	$effect(() => {
		const v = data.view;
		if (v === untrack(() => loaded)) return;
		loaded = v;
		ctx.view = v;
	});
	const buildId = $derived(data.view.build.id);

	// Live updates for this build; any "changed" event re-fetches the view.
	$effect(() => {
		return subscribeBuild(buildId, () => void ctx.refresh(), {
			onResync: () => void ctx.refresh(),
			onStatus: (s: unknown) => {
				ctx.sync = s === true || s === 'live' || s === 'open' || s === 'on' ? 'on' : 'off';
			}
		});
	});

	// Offline strip: shown at once when the browser says it is offline, otherwise only after the stream
	// has been down for a grace period, so the connect on first load and a quick reconnect never flash it.
	const GRACE_MS = 2000;
	let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine);
	let graceOver = $state(false);
	$effect(() => {
		if (ctx.sync !== 'off') {
			graceOver = false;
			return;
		}
		const t = setTimeout(() => (graceOver = true), GRACE_MS);
		return () => clearTimeout(t);
	});
	// The failure toast already says it: show the banner only once that toast is gone (the lasting record).
	const showError = $derived(
		!!ctx.error && !toasts.items.some((t) => t.kind === 'error' && t.text === ctx.error)
	);
	const showOffline = $derived(ctx.sync === 'off' && (!online || graceOver));

	// Height of the sticky strips: the desktop tab bar sticks just below them (see the style block).
	let stripsH = $state(0);
	$effect(() => {
		document.documentElement.style.setProperty('--build-strip-h', `${stripsH}px`);
		return () => document.documentElement.style.removeProperty('--build-strip-h');
	});

	// 30 s tick so elapsed / remaining timers move.
	$effect(() => {
		const t = setInterval(() => (ctx.now = Date.now()), 30000);
		return () => clearInterval(t);
	});

	const inSetup = $derived(page.route.id === '/(app)/builds/[id]/setup');
	const isDraft = $derived(ctx.view.build.kind === 'draft');
	const chapter = $derived(
		(data as { teams?: { id: string; name: string }[] }).teams?.find(
			(t) => t.id === data.view.build.organizationId
		)?.name ?? ''
	);
</script>

<svelte:head><title>{ctx.view.build.name} · TMT Build Tracker</title></svelte:head>

{#if !inSetup}
	{#if isDraft}
		<DraftHeader {chapter} />
	{:else}
		<BuildHeader {chapter} />
	{/if}
{/if}
{#if !ctx.canEdit}
	<div class="banner" role="note">
		You have view-only access to this {isDraft ? 'draft' : 'build'}. Ask a team owner for editor
		access to make changes.
	</div>
{/if}
<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />
{#if showOffline || showError}
	<div class="bl-strips" bind:offsetHeight={stripsH}>
		{#if showOffline}
			<div class="banner bl-strip" role="status" data-testid="offline-strip">
				Offline, showing the last saved state
			</div>
		{/if}
		{#if showError}
			<div class="banner bad bl-strip" role="alert" data-testid="build-error">
				<span class="bl-msg">{ctx.error}</span>
				<button
					type="button"
					class="bl-x ds-hit"
					aria-label="Dismiss"
					data-testid="build-error-dismiss"
					onclick={() => (ctx.error = null)}>&times;</button
				>
			</div>
		{/if}
	</div>
{/if}
{#if !inSetup}
	<TabBar id={ctx.id} draft={isDraft} />
{/if}
{@render children()}
<GuideViewer />

<style>
	/* Offline strip and failure banner: stuck to the top of the viewport so they stay where the maker looks.
	   Above the desktop tab bar (z 10); the phone tab bar is at the bottom, so nothing covers it. */
	.bl-strips {
		position: sticky;
		top: 0;
		z-index: 15;
		display: grid;
		gap: 8px;
		background: var(--paper);
		border-radius: var(--r-lg);
	}
	.bl-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.bl-msg {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.bl-x {
		flex: none;
		min-width: 28px;
		min-height: 28px;
		border: 0;
		border-radius: var(--r-md);
		background: transparent;
		color: inherit;
		font: 600 22px/1 var(--f-display);
		cursor: pointer;
	}
	.bl-x:focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		.bl-x {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@media (min-width: 761px) {
		:global(nav.tabs[data-bottom]) {
			top: var(--build-strip-h, 0px);
		}
	}

	/* The Design tab is a work area: wider container, tighter bottom padding, no page scroll on desktop. */
	:global(.wrap:has(.design-route)) {
		max-width: 1680px;
		padding-bottom: 16px;
		gap: 12px;
	}
</style>
