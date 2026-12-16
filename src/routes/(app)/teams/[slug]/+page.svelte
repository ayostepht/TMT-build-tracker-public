<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import LandingBoard from '#lib/components/landing/LandingBoard.svelte';
	import { phaseLabel } from '#lib/domain/phase-labels.ts';
	import { calendarDayLabel } from '#lib/components/plan-view.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const canEdit = $derived(data.canEdit);
	/** A demo sandbox user: teams are refused by the server, so say so up front. */
	const demo = $derived((page.data as { isDemo?: boolean }).isDemo === true);
	const active = $derived(data.builds.filter((b) => !b.finished));
	const finished = $derived(data.builds.filter((b) => b.finished));
</script>

{#snippet card(b: PageProps['data']['builds'][number])}
	<li class="bl-card" class:bl-done={b.finished} data-testid="build-card">
		<a class="bl-link" href={resolve('/(app)/builds/[id]', { id: b.id })}>{b.name}</a>
		<span class="bl-go" aria-hidden="true"><Icon name="chevron" size={18} /></span>
		<div class="bl-meta">
			<span class="ds-badge ds-badge--sm">{phaseLabel(b.phase)}</span>
			<span class="bl-prog">{b.progress}% printed ({b.printed}/{b.total})</span>
			{#if b.deliveryDate}<span class="bl-prog">Due {calendarDayLabel(b.deliveryDate)}</span>{/if}
			{#if b.setupStep !== null && canEdit}
				<a class="pill-link bl-setup" href={resolve('/(app)/builds/[id]/setup', { id: b.id })}
					>Setup: step {b.setupStep} of 5 <span class="btn-arrow" aria-hidden="true">→</span></a
				>
			{/if}
		</div>
	</li>
{/snippet}

{#if data.builds.length === 0}
	<div class="card stack" data-testid="landing-empty">
		<h2>Plan, print and hand off a chair</h2>
		<p>
			TMT Build Tracker helps {data.team.personal ? 'you' : 'your team'} build a MakeGood 3D TMT chair:
			pick colors, print the plates, assemble it and hand it over. Once a build is under way, this page
			shows what is printing and what to print next.
		</p>
		{#if canEdit}
			<div class="head-actions">
				<a class="btn primary" href={resolve('/(app)/builds/new')} data-testid="new-build"
					>New build</a
				>
				<a
					class="btn"
					href={resolve('/(app)/teams/[slug]/pieces', { slug: data.team.slug })}
					data-testid="saved-parts-link">Custom parts</a
				>
			</div>
		{:else}
			<p class="muted">Ask a team owner for editor access to start a build.</p>
		{/if}
	</div>
{:else}
	<!-- What is printing and what is next comes first: on a phone it is the reason to open the page. -->
	<LandingBoard views={data.landing.views} more={data.landing.more} />
	<div class="head-row">
		<h2>Builds</h2>
		<div class="head-actions">
			<a
				class="btn"
				href={resolve('/(app)/teams/[slug]/pieces', { slug: data.team.slug })}
				data-testid="saved-parts-link">Custom parts</a
			>
			{#if canEdit}
				<a class="btn primary" href={resolve('/(app)/builds/new')} data-testid="new-build"
					>New build</a
				>
			{/if}
		</div>
	</div>
	{#if active.length}
		<ul class="tpl-list bl-list">
			{#each active as b (b.id)}
				{@render card(b)}
			{/each}
		</ul>
	{:else}
		<p class="muted bl-none" data-testid="no-active-builds">No builds in progress</p>
	{/if}
	{#if finished.length}
		<details class="bl-finished" data-testid="finished-builds">
			<summary class="bl-toggle" data-testid="finished-builds-toggle"
				>Finished ({finished.length})<span class="bl-caret" aria-hidden="true"
					><Icon name="chevron" size={14} /></span
				></summary
			>
			<ul class="tpl-list bl-list">
				{#each finished as b (b.id)}
					{@render card(b)}
				{/each}
			</ul>
		</details>
	{/if}
{/if}

{#if data.team.personal}
	<div class="card stack landing-others">
		<h2>Want to build with others?</h2>
		{#if demo}
			<p class="muted" data-testid="teams-demo-note">
				This is not available in the demo. Sign in to use your own account.
			</p>
		{:else}
			<p class="muted">
				Create a team and invite people, then move builds into it from the build's settings.
			</p>
			<div>
				<a class="btn primary" href={resolve('/(app)/onboarding')}>Create a team</a>
			</div>
		{/if}
	</div>
{/if}

<style>
	/* Same section spacing as the headings above (.head-row): the card sat flush under Next up. */
	.landing-others {
		margin-top: 24px;
	}
	.head-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin-top: 24px;
		margin-bottom: 8px;
	}
	.head-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.head-row h2 {
		margin: 0;
	}
	.bl-list {
		display: grid;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	/* Compact row: name + arrow on line 1, status and progress on line 2. The whole row is one
	   link (stretched link); the Setup pill sits above it. */
	.bl-card {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: 8px;
		row-gap: 2px;
		min-height: 44px;
		padding: 8px 12px;
		background: var(--card);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
	}
	.bl-card:hover {
		border-color: var(--accent);
	}
	.bl-card:has(.bl-link:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.bl-link {
		grid-column: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: 600 var(--fs-base) / 1.25 var(--f-body);
		color: inherit;
		text-decoration: none;
	}
	.bl-link::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
	}
	.bl-link:focus-visible {
		outline: none;
	}
	.bl-none {
		margin: 0;
	}
	/* Finished builds: a quiet group below the active ones, closed until asked for. */
	.bl-finished {
		margin-top: 12px;
	}
	.bl-toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 14px;
		border: 1px solid var(--field-line);
		border-radius: 999px;
		background: var(--card);
		cursor: pointer;
		list-style: none;
		font: 600 var(--fs-sm) / 1.2 var(--f-body);
		color: var(--ink);
	}
	.bl-toggle::-webkit-details-marker {
		display: none;
	}
	.bl-toggle::marker {
		content: '';
	}
	.bl-toggle:hover {
		border-color: var(--accent);
	}
	.bl-toggle:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	/* Disclosure chevron: points right, turns down when open. */
	.bl-caret {
		display: inline-flex;
		color: var(--accent);
	}
	.bl-finished[open] > .bl-toggle .bl-caret {
		transform: rotate(90deg);
	}
	.bl-finished[open] > .bl-toggle {
		margin-bottom: 8px;
	}
	.bl-finished .bl-list {
		margin-bottom: 4px;
	}
	.bl-done {
		min-height: 36px;
		padding: 4px 12px;
		background: transparent;
	}
	.bl-done .bl-link {
		font-weight: 500;
		color: var(--muted);
	}
	.bl-done .bl-go {
		color: var(--muted);
	}
	@media (pointer: coarse) {
		.bl-toggle {
			min-height: 44px;
		}
		.bl-done {
			min-height: 44px;
		}
	}
	.bl-go {
		grid-column: 2;
		grid-row: 1;
		color: var(--accent);
		display: inline-flex;
		line-height: 1;
	}
	.bl-meta {
		grid-column: 1 / -1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 8px;
		min-width: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.bl-setup {
		position: relative;
		z-index: 1;
		min-height: 32px;
	}
</style>
