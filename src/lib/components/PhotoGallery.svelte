<script lang="ts">
	import Icon from './Icon.svelte';
	import AskDialog from './AskDialog.svelte';
	import { createAsk } from '#lib/client/ask.svelte.ts';
	import { deletePhoto, photoUrl, uploadPhoto } from '#lib/client/api.ts';
	import { downscalePhoto } from '#lib/client/images.ts';
	import { rememberOpener } from '#lib/client/focus.ts';
	import type { PhotoKind } from '#lib/domain/types.ts';
	import { ago, getBuildCtx } from './build-context.svelte.ts';

	let {
		kinds,
		uploadKind,
		label = 'photo',
		emptyText = 'No photos yet.'
	}: { kinds: PhotoKind[]; uploadKind: PhotoKind; label?: string; emptyText?: string } = $props();

	const ctx = getBuildCtx();
	const photos = $derived(ctx.view.photos.filter((p) => kinds.includes(p.kind)));
	let busy = $state<string | null>(null);
	let error = $state('');
	let open = $state<number | null>(null);
	let input = $state<HTMLInputElement>();
	let addBtn = $state<HTMLButtonElement>();
	let gridEl = $state<HTMLUListElement>();
	// Last photo shown in the viewer: where focus goes if its thumbnail is gone (photo deleted).
	let lastShown = 0;
	$effect(() => {
		if (idx !== null) lastShown = idx;
	});
	const asking = createAsk();

	async function pick(e: Event & { currentTarget: HTMLInputElement }) {
		const files = [...(e.currentTarget.files ?? [])];
		e.currentTarget.value = '';
		error = '';
		let n = 0;
		for (const f of files) {
			n++;
			busy = `Uploading ${n} of ${files.length}`;
			try {
				const s = await downscalePhoto(f);
				await uploadPhoto(ctx.id, {
					kind: uploadKind,
					file: s.full,
					thumb: s.thumb,
					width: s.width,
					height: s.height
				});
			} catch (err) {
				error = err instanceof Error ? err.message : 'That photo did not upload.';
				break;
			}
		}
		busy = null;
		await ctx.refresh();
	}

	async function remove(id: string) {
		if (
			!(await asking.ask('Delete this photo?', {
				title: 'Delete photo?',
				confirmLabel: 'Delete',
				danger: true
			}))
		)
			return;
		await ctx.act(() => deletePhoto(ctx.id, id));
		open = idx;
	}

	function show(i: number) {
		open = i;
	}
	function close() {
		open = null;
	}
	/** Opens the element as a modal <dialog>: native focus trap, inert page, Escape and focus restore. */
	function modal(node: HTMLDialogElement) {
		let gone = false;
		const giveFocusBack = rememberOpener(() => {
			const thumbs = gridEl?.querySelectorAll<HTMLElement>('.thumb');
			return thumbs?.length ? thumbs[Math.min(lastShown, thumbs.length - 1)] : addBtn;
		});
		node.showModal();
		node.querySelector<HTMLElement>('[data-initial]')?.focus({ preventScroll: true });
		// Native Escape closes the dialog and fires `close`; ignore the one our own teardown causes.
		const onnative = () => {
			if (!gone) close();
		};
		node.addEventListener('close', onnative);
		return {
			destroy() {
				gone = true;
				if (node.open) node.close();
				giveFocusBack(node);
			}
		};
	}
	function onkeydown(e: KeyboardEvent) {
		if (open === null || idx === null) return;
		// A question on top (delete photo) takes the keys; the viewer stays. Escape is the dialog's own.
		if (asking.current) return;
		if (e.key === 'ArrowLeft' && idx > 0) open = idx - 1;
		else if (e.key === 'ArrowRight' && idx < photos.length - 1) open = idx + 1;
	}
	// `open` clamped to the photos that exist: when the shown photo is deleted the list shrinks
	// before `open` is updated, and the viewer must not unmount and remount in between (the
	// remounted dialog would record <body> as its opener and focus would not come back).
	const idx = $derived(open !== null && photos.length ? Math.min(open, photos.length - 1) : null);
	const cur = $derived(idx !== null ? photos[idx] : undefined);
</script>

<svelte:window {onkeydown} />

<AskDialog ask={asking} />

<div class="gallery">
	{#if ctx.canEdit}
		<div class="up">
			<button
				bind:this={addBtn}
				type="button"
				class="btn"
				disabled={busy !== null}
				onclick={() => input?.click()}>Add {label}s</button
			>
			<input
				bind:this={input}
				type="file"
				accept="image/*"
				multiple
				hidden
				onchange={pick}
				data-testid="photo-input"
			/>
			{#if busy}<span class="muted" role="status">{busy}…</span>{/if}
		</div>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if photos.length}
		<ul class="grid" bind:this={gridEl}>
			{#each photos as p, i (p.id)}
				<li>
					<button
						type="button"
						class="thumb"
						onclick={() => show(i)}
						aria-label="Open {label} {i + 1}"
					>
						<img
							src={photoUrl(ctx.id, p.id, true)}
							alt={p.caption || `${label} ${i + 1}`}
							loading="lazy"
						/>
					</button>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted">{emptyText}</p>
	{/if}
</div>

{#if cur && idx !== null}
	<dialog
		class="ds-modal pg-box"
		aria-label="Photo viewer"
		use:modal
		onclick={(e) => e.target === e.currentTarget && close()}
	>
		<div class="lhead">
			<span class="muted"
				>{idx + 1} of {photos.length} · {cur.createdByName ?? 'Someone'}, {ago(cur.createdAt)}</span
			>
			<button type="button" class="x ds-hit" aria-label="Close photo" data-initial onclick={close}
				><Icon name="close" size={18} /></button
			>
		</div>
		<div class="limg"><img src={photoUrl(ctx.id, cur.id)} alt={cur.caption || `${label}`} /></div>
		<div class="lfoot">
			<button type="button" class="btn sm" disabled={idx === 0} onclick={() => (open = idx - 1)}
				><Icon name="chevron-left" size={14} /> Prev</button
			>
			<span class="cap">{cur.caption}</span>
			{#if ctx.canEdit}
				<button type="button" class="btn sm danger" onclick={() => remove(cur.id)}>Delete</button>
			{/if}
			<button
				type="button"
				class="btn sm"
				disabled={idx >= photos.length - 1}
				onclick={() => (open = idx + 1)}>Next <Icon name="chevron" size={14} /></button
			>
		</div>
	</dialog>
{/if}

<style>
	.gallery {
		display: grid;
		gap: 10px;
	}
	.up {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
		gap: 8px;
	}
	.thumb {
		display: block;
		width: 100%;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		overflow: hidden;
		background: var(--paper);
		aspect-ratio: 1;
		cursor: zoom-in;
	}
	.thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.pg-box {
		width: min(1100px, calc(100vw - 24px));
		max-height: calc(100dvh - 24px);
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		overflow: hidden;
	}
	.lhead,
	.lfoot {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
	}
	.lhead {
		justify-content: space-between;
	}
	.lfoot .cap {
		flex: 1;
		min-width: 0;
		font-size: var(--fs-md);
	}
	.x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line);
		background: var(--paper);
		border-radius: var(--r-lg);
		width: 40px;
		height: 40px;
		font-size: var(--fs-lg);
	}
	.limg {
		min-height: 0;
		display: grid;
		place-items: center;
		background: #000;
		overflow: hidden;
	}
	.limg img {
		max-width: 100%;
		max-height: 72vh;
		object-fit: contain;
	}
</style>
