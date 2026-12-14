<script lang="ts">
	import { DESIGN_NAME_MAX } from '#lib/domain/limits.ts';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { createDesign, uploadDesignSnapshot } from '#lib/client/api.ts';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';

	let { snapshot }: { snapshot?: () => Promise<Blob> } = $props();

	const ctx = getBuildCtx();
	let name = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let saved = $state<{ slug: string; name: string } | null>(null);
	let copied = $state(false);

	const url = $derived(saved ? `${page.url.origin}/designs/${saved.slug}` : '');

	async function save() {
		error = null;
		if (!name.trim()) {
			error = 'Give the design a name.';
			return;
		}
		busy = true;
		try {
			const d = await createDesign({ buildId: ctx.id, name: name.trim() });
			saved = { slug: d.slug, name: name.trim() };
			if (snapshot) {
				try {
					await uploadDesignSnapshot(d.id, await snapshot());
				} catch {
					/* the preview is optional; the design is saved without it */
				}
			}
			name = '';
		} catch (e) {
			error = e instanceof Error ? e.message : 'That did not save.';
		} finally {
			busy = false;
		}
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(url);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			/* the field is selectable as a fallback */
		}
	}
</script>

<section class="save" aria-label="Share or save as design">
	<div class="save-head">
		<h3 class="save-title">Save a copy</h3>
		<InfoTip label="About saving a copy">
			Your changes to this build are already saved. Save a copy of the colors as a design to reuse
			on another build, or share it to the gallery from its page.
		</InfoTip>
	</div>
	{#if ctx.canEdit}
		<form
			class="stack"
			onsubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<label class="field">
				Design name
				<input bind:value={name} maxlength={DESIGN_NAME_MAX} placeholder="e.g. Ocean blues" />
			</label>
			{#if error}<div class="error" role="alert">{error}</div>{/if}
			<button class="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save design'}</button>
		</form>
	{:else}
		<p class="muted">You have view-only access, so you cannot save designs from this build.</p>
	{/if}
	{#if saved}
		<div class="done" role="status" data-testid="design-saved">
			<b>Saved "{saved.name}".</b>
			Only you and people in your teams can open this link. Share it to the gallery from the design page.
			<div class="link">
				<input
					readonly
					value={url}
					aria-label="Design link"
					onfocus={(e) => e.currentTarget.select()}
				/>
				<button type="button" class="btn sm" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
			</div>
			<a class="btn sm go" href={resolve('/(app)/designs/[slug]', { slug: saved.slug })}
				>Open design page <span class="btn-arrow" aria-hidden="true">→</span></a
			>
		</div>
	{/if}
</section>

<style>
	.save {
		display: grid;
		gap: var(--sp-6);
	}
	p {
		margin: 0;
	}
	.save-head {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.save-title {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.done {
		display: grid;
		gap: var(--sp-3);
		background: var(--ok-soft);
		border-radius: var(--r-lg);
		padding: var(--sp-5) var(--sp-6);
	}
	.link {
		display: flex;
		gap: var(--sp-4);
	}
	.link input {
		flex: 1;
		min-width: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: var(--fs-sm) var(--f-mono);
	}
</style>
