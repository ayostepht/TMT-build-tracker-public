<script lang="ts">
	import { BUILD_NAME_MAX } from '#lib/domain/limits.ts';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { resolve } from '$app/paths';
	import {
		applyDesign,
		allowGallerySharing,
		createBuild,
		deleteDesign,
		previewApplyDesign,
		shareDesign,
		unshareDesign
	} from '#lib/client/api.ts';
	import { offerDesignUndo, snapshotBuild } from '#lib/client/design-undo.ts';
	import type { ApplyMode } from '#lib/domain/design-apply.ts';
	import Dialog from '#lib/components/design/share/Dialog.svelte';
	import ShareDialog from '#lib/components/gallery/ShareDialog.svelte';
	import StartedApplyDialog from '#lib/components/design/share/StartedApplyDialog.svelte';
	import ModelStage from '#lib/components/design/ModelStage.svelte';
	import Swatch from '#lib/components/Swatch.svelte';
	import { filamentLabel, roleLabel, sortRoles } from '#lib/domain/labels.ts';
	import { tick } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const d = $derived(data.design);

	const colors = $derived(
		Object.fromEntries(
			d.parts.flatMap((p) => {
				const r = d.roles.find((x) => x.key === p.role);
				return r ? [[p.slug, r.hex] as const] : [];
			})
		)
	);
	const bySlot = $derived(
		sortRoles(d.roles, (r) => r.key).map((r) => ({
			role: r,
			parts: d.parts.filter((p) => p.role === r.key)
		}))
	);

	let workspace = $state('');
	let buildName = $state('');
	let target = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let note = $state<string | null>(null);

	$effect(() => {
		if (!workspace) workspace = data.targets.workspaces[0]?.id ?? '';
		if (!target) target = data.targets.builds[0]?.id ?? '';
		if (!buildName) buildName = `${d.name} chair`;
	});

	let useCard = $state<HTMLElement>();
	let useHeading = $state<HTMLElement>();
	let nameInput = $state<HTMLInputElement>();
	let targetSelect = $state<HTMLSelectElement>();
	let flash = $state(false);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;

	/** The primary button: bring the Use card into view, focus its first control, and flash it. */
	async function goToUse() {
		if (!useCard) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const phone = window.matchMedia('(max-width: 899px)').matches;
		useCard.scrollIntoView({
			behavior: reduce ? 'auto' : 'smooth',
			block: phone ? 'start' : 'nearest'
		});
		(nameInput ?? targetSelect ?? useHeading)?.focus({ preventScroll: true });
		// Restart the highlight even on a repeat click.
		clearTimeout(flashTimer);
		flash = false;
		await tick();
		void useCard.offsetWidth;
		flash = true;
		flashTimer = setTimeout(() => (flash = false), 1400);
	}

	async function run(fn: () => Promise<void>) {
		error = null;
		note = null;
		busy = true;
		try {
			await fn();
		} catch (e) {
			error = e instanceof Error ? e.message : 'That did not work.';
		} finally {
			busy = false;
		}
	}

	const start = () =>
		run(async () => {
			if (!buildName.trim()) throw new Error('Give the build a name.');
			const id = await createBuild({
				organizationId: workspace,
				templateId: d.templateId,
				designId: d.id,
				name: buildName.trim()
			});
			await goto(resolve('/(app)/builds/[id]/setup', { id }));
		});

	/** Which confirmation dialog is open (replaces the browser confirm()). */
	let asking = $state<'copy' | 'started' | 'delete' | 'gallery' | 'allow' | null>(null);
	const targetBuild = $derived(data.targets.builds.find((x) => x.id === target));

	const askCopy = () => {
		if (!targetBuild) {
			error = 'Pick a build.';
			return;
		}
		error = null;
		// A build that has started printing asks how to apply (colors only or also print files).
		asking = targetBuild.started ? 'started' : 'copy';
	};

	/** Started build: apply in the chosen mode. A failure goes back to the dialog, which stays open. */
	const copyStarted = async (mode: ApplyMode) => {
		const b = targetBuild;
		if (!b) throw new Error('Pick a build.');
		const before = await snapshotBuild(b.id);
		const r = await applyDesign(d.id, b.id, {
			mode,
			...(mode === 'full' ? { confirm: true } : {})
		});
		const left = r.skipped?.length ?? 0;
		offerDesignUndo(
			mode === 'full'
				? `Applied "${d.name}" to "${b.name}" (colors and print files)`
				: `Applied the colors of "${d.name}" to "${b.name}"${left ? `; ${left} ${left === 1 ? 'slot' : 'slots'} left as they were` : ''}`,
			b.id,
			before
		);
		asking = null;
		await goto(resolve('/(app)/builds/[id]/design', { id: b.id }));
	};

	const copy = () =>
		run(async () => {
			asking = null;
			const b = data.targets.builds.find((x) => x.id === target);
			if (!b) throw new Error('Pick a build.');
			await applyDesign(d.id, b.id);
			await goto(resolve('/(app)/builds/[id]/design', { id: b.id }));
		});

	const shareToGallery = () =>
		run(async () => {
			await shareDesign(d.id);
			asking = null;
			await invalidateAll();
			note = 'Shared to the gallery.';
		});

	const stopSharing = () =>
		run(async () => {
			await unshareDesign(d.id);
			await invalidateAll();
			note = 'No longer in the gallery.';
		});

	const allowSharing = () =>
		run(async () => {
			await allowGallerySharing(d.id);
			asking = null;
			await invalidateAll();
			note = 'Sharing is allowed again.';
		});

	const remove = () =>
		run(async () => {
			asking = null;
			await deleteDesign(d.id);
			await goto(resolve('/(app)/designs'));
		});
</script>

{#snippet adminHidden()}
	{#if data.hiddenInfo}
		<section class="ds-card" data-testid="gallery-hidden-admin">
			<h2>Hidden from the gallery</h2>
			<p class="muted small">
				Hidden{data.hiddenInfo.byName ? ` by ${data.hiddenInfo.byName}` : ''} on {new Date(
					data.hiddenInfo.at
				).toLocaleDateString(undefined, { dateStyle: 'medium' })}. The author can't share it until
				you allow it.
			</p>
			<div class="acts">
				<button class="btn" disabled={busy} onclick={() => (asking = 'allow')}
					>Allow sharing again</button
				>
			</div>
		</section>
	{/if}
{/snippet}

<svelte:head><title>{d.name} · Designs · TMT Build Tracker</title></svelte:head>

<section class="page-stack">
	<a class="btn ghost sm back" href={resolve('/(app)/designs')}
		><span class="btn-arrow" aria-hidden="true">←</span> All designs</a
	>
	<div class="top">
		<div class="titles">
			<h1>{d.name}</h1>
			<p class="muted">
				{d.templateName} · {d.authorName ? `By ${d.authorName}` : 'Included with the kit'} · {d.shared
					? 'in the gallery'
					: 'private'}
			</p>
			{#if data.credit}
				<p class="muted" data-testid="copied-from">
					Copied from
					<a href={resolve('/(app)/gallery/[slug]', { slug: data.credit.slug })}
						>{data.credit.name}</a
					>
					by {data.credit.sharerName}
				</p>
			{/if}
		</div>
		<button class="btn primary usebtn" data-testid="use-design" onclick={goToUse}
			>Use this design</button
		>
	</div>

	<div class="cols">
		<div class="stagebox">
			{#if data.model}
				<ModelStage
					model={data.model}
					{colors}
					hidden={data.hidden}
					siteAdmin={data.siteAdmin}
					label="Design preview"
				/>
			{:else if d.hasSnapshot}
				<img class="snap" src="/api/designs/{d.id}/snapshot.png" alt="Preview of {d.name}" />
			{:else}
				<ModelStage model={null} {colors} siteAdmin={data.siteAdmin} />
			{/if}
		</div>

		<div class="side">
			<section class="ds-card">
				<h2>Filaments</h2>
				<ul class="slots">
					{#each bySlot as s (s.role.key)}
						<li data-role={s.role.key}>
							<Swatch hex={s.role.hex} tpu={/^tp/i.test(s.role.material)} />
							<span class="txt">
								<b>{roleLabel(s.role.key, s.role)}</b>
								<span class="muted">{filamentLabel(s.role, s.role.key)}</span>
								<details class="parts">
									<summary>{s.parts.length} parts</summary>
									<span class="muted">{s.parts.map((p) => p.name).join(', ') || 'No parts'}</span>
								</details>
							</span>
						</li>
					{/each}
				</ul>
			</section>

			{#if error}<div class="error" role="alert">{error}</div>{/if}
			{#if note}<div class="muted" role="status">{note}</div>{/if}

			<section class="ds-card" id="use" class:flash bind:this={useCard}>
				<h2 tabindex="-1" bind:this={useHeading}>Use this design</h2>
				<div class="opt">
					<h3>Start a new build</h3>
					{#if data.targets.workspaces.length}
						<label class="field">
							Team or My builds
							<select bind:value={workspace}>
								{#each data.targets.workspaces as w (w.id)}<option value={w.id}>{w.name}</option
									>{/each}
							</select>
						</label>
						<label class="field">
							Build name
							<input bind:value={buildName} bind:this={nameInput} maxlength={BUILD_NAME_MAX} />
						</label>
						<button class="btn primary" disabled={busy} onclick={start}>Start a build</button>
					{:else}
						<p class="muted">
							You need to be an editor in a team (or have My builds) to start a build.
						</p>
					{/if}
				</div>

				{#if data.targets.builds.length}
					<div class="opt">
						<div class="ds-title">
							<h3>Or copy it into a build or draft you have</h3>
							<InfoTip label="About copying a design into a build"
								>Replaces that build's filament names, materials, colors and every part's slot.
								Spools stay. If the build has started printing you can apply the colors only.</InfoTip
							>
						</div>
						<label class="field">
							Build or draft
							<select bind:value={target} bind:this={targetSelect}>
								{#each data.targets.builds as b (b.id)}
									<option value={b.id}>{b.name} ({b.workspaceName})</option>
								{/each}
							</select>
						</label>
						<button class="btn" disabled={busy} onclick={askCopy}>Copy into my build…</button>
					</div>
				{/if}
			</section>

			{#if !d.mine && data.siteAdmin && data.hiddenInfo}
				{@render adminHidden()}
			{/if}

			{#if d.mine}
				<section class="ds-card" data-testid="gallery-card">
					<h2>Gallery</h2>
					{#if d.shared}
						<p class="muted small">
							In the shared gallery: every signed-in user can see it and save a copy. Used by {data.copies}
							other {data.copies === 1 ? 'maker' : 'makers'}.
						</p>
						<div class="acts">
							<a class="btn" href={resolve('/(app)/gallery/[slug]', { slug: d.slug })}
								>View in the gallery</a
							>
							<button class="btn" disabled={busy} onclick={stopSharing}>Stop sharing</button>
						</div>
					{:else if d.hiddenFromGalleryAt}
						<p class="muted small" data-testid="gallery-hidden-notice">
							A site admin removed this design from the gallery. You can't share it again unless an
							admin allows it.
						</p>
					{:else}
						<p class="muted small">
							Share this design so every signed-in user can see it in the gallery and use it. You
							see what becomes visible before it goes live.
						</p>
						<div class="acts">
							<button class="btn" disabled={busy} onclick={() => (asking = 'gallery')}
								>Share to the gallery…</button
							>
						</div>
					{/if}
				</section>
				{#if data.siteAdmin && data.hiddenInfo}
					{@render adminHidden()}
				{/if}
				<section class="ds-card">
					<h2>Link</h2>
					<p class="muted small">
						{d.shared
							? 'Anyone signed in with this link can see and use this design.'
							: 'Only you and people in your teams can open this link. Share it to the gallery to open it up.'}
					</p>
					<label class="field">
						Link
						<input
							readonly
							value="{page.url.origin}/designs/{d.slug}"
							onfocus={(e) => e.currentTarget.select()}
						/>
					</label>
					<div class="acts">
						<button class="btn danger" disabled={busy} onclick={() => (asking = 'delete')}
							>Delete design</button
						>
					</div>
				</section>
			{/if}
		</div>
	</div>
</section>

{#if asking === 'gallery'}
	<ShareDialog
		name={d.name}
		roles={d.roles}
		sharerName={data.sharerName}
		hasSnapshot={d.hasSnapshot}
		{busy}
		onconfirm={shareToGallery}
		oncancel={() => (asking = null)}
	/>
{:else if asking === 'allow'}
	<Dialog
		title="Allow sharing again?"
		onclose={() => (asking = null)}
		testid="allow-sharing-dialog"
	>
		<div class="confirm">
			<p>
				Let the author of "{d.name}" share it to the gallery again? It stays private until they
				share it.
			</p>
			<div class="acts">
				<button class="btn" type="button" onclick={() => (asking = null)}>Cancel</button>
				<button class="btn primary" type="button" disabled={busy} onclick={allowSharing}>
					Allow sharing again
				</button>
			</div>
		</div>
	</Dialog>
{:else if asking === 'copy' && targetBuild}
	<Dialog title="Replace colors?" onclose={() => (asking = null)} testid="copy-design-dialog">
		<div class="confirm">
			<p>
				Replace the colors of "{targetBuild.name}" with "{d.name}"? Filament names, materials,
				colors and every part's slot change. Spools stay, and plates that are already arranged are
				re-arranged for the new colors.
			</p>
			<div class="acts">
				<button class="btn" type="button" onclick={() => (asking = null)}>Cancel</button>
				<button class="btn primary" type="button" disabled={busy} onclick={copy}>
					Replace colors
				</button>
			</div>
		</div>
	</Dialog>
{:else if asking === 'started' && targetBuild}
	<StartedApplyDialog
		load={() => previewApplyDesign(d.id, targetBuild.id)}
		onchoose={copyStarted}
		oncancel={() => (asking = null)}
	/>
{:else if asking === 'delete'}
	<Dialog
		title="Delete design?"
		onclose={() => (asking = null)}
		testid="delete-design-dialog"
		danger
	>
		<div class="confirm">
			<p>Delete "{d.name}"? Builds already made from it keep their colors.</p>
			<div class="acts">
				<button class="btn" type="button" data-cancel onclick={() => (asking = null)}>Cancel</button
				>
				<button class="btn danger" type="button" disabled={busy} onclick={remove}>
					Delete design
				</button>
			</div>
		</div>
	</Dialog>
{/if}

<style>
	.confirm {
		display: grid;
		gap: var(--sp-6);
	}
	.confirm p {
		margin: 0;
	}
	section.page-stack {
		display: grid;
		gap: var(--sp-8);
	}
	h1,
	h2,
	h3,
	p {
		margin: 0;
	}
	h3 {
		font-size: var(--fs-base);
	}
	.ds-title {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.top {
		display: flex;
		gap: var(--sp-6);
		align-items: flex-end;
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.titles {
		display: grid;
		gap: var(--sp-2);
		min-width: 0;
	}
	.usebtn {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding-inline: var(--sp-9);
	}
	.cols {
		display: grid;
		gap: var(--sp-8);
		align-items: start;
	}
	.stagebox {
		height: 55vh;
		min-height: 260px;
	}
	.snap {
		width: 100%;
		border-radius: var(--r-lg);
		border: 1px solid var(--line);
	}
	.side {
		display: grid;
		gap: var(--sp-7);
		min-width: 0;
	}
	.slots {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-6);
	}
	.slots li {
		display: flex;
		gap: var(--sp-5);
		align-items: flex-start;
	}
	.txt {
		display: grid;
		min-width: 0;
		gap: 1px;
	}
	.parts {
		font-size: var(--fs-sm);
	}
	@media (pointer: coarse) {
		.parts summary {
			display: flex;
			align-items: center;
			min-height: 44px;
		}
	}
	.parts summary {
		cursor: pointer;
		color: var(--muted);
		width: fit-content;
	}
	#use {
		scroll-margin-top: var(--sp-6);
		gap: var(--sp-8);
	}
	#use h2:focus {
		outline: none;
	}
	#use.flash {
		animation: use-flash 1.4s ease-out;
	}
	@keyframes use-flash {
		0%,
		60% {
			outline: 3px solid var(--accent);
			outline-offset: 2px;
			box-shadow: 0 0 0 8px var(--accent-soft);
		}
		100% {
			outline: 3px solid transparent;
			outline-offset: 2px;
			box-shadow: 0 0 0 8px transparent;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		#use.flash {
			animation: none;
			outline: 3px solid var(--accent);
			outline-offset: 2px;
		}
	}
	.opt {
		display: grid;
		gap: var(--sp-5);
	}
	.opt + .opt {
		border-top: 1px solid var(--line);
		padding-top: var(--sp-8);
	}
	.small {
		font-size: var(--fs-sm);
	}
	.acts {
		display: flex;
		gap: var(--sp-4);
		flex-wrap: wrap;
	}
	select,
	input {
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font-size: var(--fs-base);
	}
	/* The primary action stays reachable on a phone while the page scrolls. */
	@media (max-width: 899px) {
		#use {
			scroll-margin-top: 80px;
		}
		.top {
			position: sticky;
			top: 0;
			z-index: 5;
			background: var(--paper);
			padding: var(--sp-4) 0;
			align-items: center;
			border-bottom: 1px solid var(--line);
		}
		.top p {
			display: none;
		}
		.top h1 {
			font-size: var(--fs-lg);
		}
	}
	@media (min-width: 900px) {
		.cols {
			grid-template-columns: minmax(0, 1.25fr) minmax(320px, 1fr);
		}
		/* The primary action sits next to the button that leads to it. */
		#use {
			order: -2;
		}
		.side > :global([role='alert']),
		.side > :global([role='status']) {
			order: -1;
		}
		.stagebox {
			height: min(70vh, 680px);
			position: sticky;
			top: 12px;
		}
	}
</style>
