<script lang="ts">
	import { TEAM_NAME_MAX } from '#lib/domain/limits.ts';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	/** A demo sandbox user: the server refuses teams, so the form says so instead of failing on submit. */
	const demo = $derived((page.data as { isDemo?: boolean }).isDemo === true);
</script>

<svelte:head><title>Teams · TMT Build Tracker</title></svelte:head>

<section class="stack narrow">
	<h1>Build with others</h1>
	<p class="muted">
		A team is a group of makers who share builds, progress and filament. Your own builds stay in My
		builds until you move them to a team.
	</p>

	{#if data.invitations.length}
		<div class="card stack">
			<h2>Invitations for you</h2>
			{#each data.invitations as i (i.id)}
				<div>
					<b>{i.team}</b> invited you as {i.role} (from {i.inviter}).
					<a class="btn primary" href={resolve('/invite/[id]', { id: i.id })}>View invitation</a>
				</div>
			{/each}
		</div>
	{/if}

	{#if demo}
		<div class="card stack" data-testid="teams-demo-note">
			<h2>Create a team</h2>
			<p class="muted">This is not available in the demo. Sign in to use your own account.</p>
			<div><a class="btn primary" href={resolve('/login')}>Sign in</a></div>
		</div>
	{:else}
		<form class="card stack" method="post" action="?/create" use:enhance>
			<h2>Create a team</h2>
			{#if form?.error}<div class="error" role="alert">{form.error}</div>{/if}
			{#if form?.duplicate}
				<div class="warn" role="alert" data-testid="team-duplicate">
					You already have a team called {form.duplicate}. Press the button again to create another
					one with the same name, or choose a different name.
				</div>
				<input type="hidden" name="confirm" value={form.duplicate} />
			{/if}
			<label class="field"
				>Team name<input
					name="name"
					required
					maxlength={TEAM_NAME_MAX}
					value={form?.duplicate ?? ''}
				/></label
			>
			<button class="btn primary">{form?.duplicate ? 'Create anyway' : 'Create team'}</button>
		</form>
	{/if}

	<p>
		<a class="btn ghost sm back" href={resolve('/(app)/workspace')}
			><span class="btn-arrow" aria-hidden="true">←</span> Back to my builds</a
		>
	</p>
</section>

<style>
	.warn {
		background: var(--warn-soft, var(--accent-soft));
		color: var(--ink);
		border: 1px solid var(--warn, var(--accent));
		padding: var(--sp-4) var(--sp-5);
		border-radius: var(--r-md);
		font-size: var(--fs-md);
	}
</style>
