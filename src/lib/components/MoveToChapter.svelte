<script lang="ts">
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { inlineConfirm } from '#lib/client/focus.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { moveBuild } from '#lib/client/api.ts';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';

	type Workspace = { id: string; name: string; slug: string; role: string; personal: boolean };

	const ctx = getBuildCtx();
	const workspaces = $derived(((page.data as { teams?: Workspace[] }).teams ?? []) as Workspace[]);
	const current = $derived(workspaces.find((t) => t.id === ctx.view.build.organizationId));
	const targets = $derived(
		workspaces.filter((t) => !t.personal && (t.role === 'owner' || t.role === 'editor'))
	);
	let choice = $state('');
	let confirming = $state(false);
	let trigger = $state<HTMLButtonElement>();
	const target = $derived(targets.find((t) => t.id === (choice || targets[0]?.id)));

	let moving = $state(false);
	async function move() {
		if (!target || moving) return;
		moving = true;
		const ok = await ctx.act(() => moveBuild(ctx.id, target.id));
		if (ok) await goto(resolve('/(app)/teams/[slug]', { slug: target.slug }));
		else moving = false;
	}
</script>

{#if current?.personal && ctx.view.role === 'owner'}
	<section class="card">
		<div class="mc-title">
			<h2>Move to team</h2>
			{#if targets.length}<InfoTip label="About moving to a team"
					>Share this build with a team you own or edit.</InfoTip
				>{/if}
		</div>
		{#if targets.length}
			{#if !confirming}
				<div class="form-grid">
					<label class="field"
						>Team
						<select bind:value={choice}>
							{#each targets as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
						</select>
					</label>
				</div>
				<div>
					<button class="btn" type="button" bind:this={trigger} onclick={() => (confirming = true)}
						>Move to team…</button
					>
				</div>
			{:else}
				<div
					role="alertdialog"
					aria-label="Confirm move"
					tabindex="-1"
					use:inlineConfirm={{
						initial: 'button:not(.primary)',
						oncancel: () => (confirming = false),
						returnTo: () => trigger
					}}
					style="display:grid;gap:10px"
				>
					<strong>Move "{ctx.view.build.name}" to {target?.name}?</strong>
					<p class="muted mc-note" data-testid="move-consequence">
						The team's members will see it and can work on it.
					</p>
					<div>
						<button
							class="btn primary"
							type="button"
							disabled={moving}
							aria-busy={moving}
							onclick={move}>{moving ? 'Moving…' : 'Move build'}</button
						>
						<button class="btn" type="button" disabled={moving} onclick={() => (confirming = false)}
							>Cancel</button
						>
					</div>
				</div>
			{/if}
		{:else}
			<p class="muted">
				You are not part of a team yet. <a href={resolve('/(app)/onboarding')}>Create a team</a> to share
				this build.
			</p>
		{/if}
	</section>
{/if}

<style>
	.mc-title {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.mc-title h2 {
		margin: 0;
	}
	.mc-note {
		margin: 0;
	}
</style>
