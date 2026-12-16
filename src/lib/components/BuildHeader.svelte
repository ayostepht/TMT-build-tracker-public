<script lang="ts">
	import { overallProgress, filamentStats } from '#lib/domain/index.ts';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { buildKpis } from '#lib/domain/kpis.ts';
	import type { BuildPhase } from '#lib/domain/types.ts';
	import { phaseLabel } from '#lib/domain/phase-labels.ts';
	import InfoTip from './InfoTip.svelte';
	import { calendarDayLabel } from './plan-view.ts';
	import { getBuildCtx } from './build-context.svelte.ts';

	let { chapter = '' }: { chapter?: string } = $props();
	const ctx = getBuildCtx();

	/** The Design tab is a work area: drop the progress stats so the chair starts near the top. */
	const compact = $derived(page.route.id === '/(app)/builds/[id]/design');
	/** Phones: only Overview keeps the facts line; on every other tab it moves into the tip. */
	const quiet = $derived(page.route.id !== '/(app)/builds/[id]');
	const prog = $derived(overallProgress(ctx.view));
	/** The four Stats headline numbers, from the same function as the Stats tab so the text matches. */
	const k = $derived(buildKpis(ctx.view, new Date(ctx.now)));
	/** Parts still to print that have no weight at all: the filament estimate leaves them out. */
	const unweighed = $derived(new Set(filamentStats(ctx.view).flatMap((s) => s.unknownParts)).size);
	/** "30.5 h of ~382 h" -> ["30.5 h", "382 h"]: the figure in ink, the total muted. */
	const splitEst = (e: string | null): [string, string] | null => {
		const m = e?.match(/^(.*?) of ~(.*)$/);
		return m ? [m[1], m[2]] : null;
	};
	const timeEst = $derived(splitEst(k.time.est));
	const filEst = $derived(splitEst(k.filament.est));
	/** Every fact links to Stats; its name carries the full sentence (what the old cards held). */
	const facts = $derived([
		{
			key: 'parts',
			name: `Parts printed: ${k.parts.label}`,
			full: k.parts.detail
		},
		{
			key: 'time',
			name: `Printing time: ${k.time.label} logged`,
			full: `${k.time.detail}${k.time.est ? `. ${k.time.est}` : ''}`
		},
		{
			key: 'filament',
			name: `Filament used: ${k.filament.label}`,
			full: `${k.filament.detail}. ${k.filament.est}${
				unweighed
					? `. ${unweighed} ${unweighed === 1 ? 'part has' : 'parts have'} no weight and ${unweighed === 1 ? 'is' : 'are'} not counted: add a weight on the Print tab`
					: ''
			}`
		},
		{
			key: 'finish',
			name: `Projected finish: ${k.finish.label}`,
			full: k.finish.detail
		}
	]);
	const factFull = (key: string) => facts.find((f) => f.key === key)?.full ?? '';
	const b = $derived(ctx.view.build);
	const kicker = $derived(
		[chapter, b.templateName, [b.recipient, b.hospital].filter(Boolean).join(' · ')]
			.filter(Boolean)
			.join(' · ')
	);
	const phaseTone = (p: BuildPhase) =>
		p === 'done'
			? 'ds-state--ok'
			: p === 'design' || p === 'plates'
				? 'ds-state--todo'
				: 'ds-state--run';
	const pct = (n: number) => (prog.total ? (n / prog.total) * 100 : 0);
	const meterLabel = $derived(
		`${prog.printed} of ${prog.total} parts printed, ${prog.printing} printing, ${prog.reprint} to reprint`
	);
	let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine);
	const syncText = $derived(
		!ctx.canEdit && ctx.sync === 'on'
			? 'Live · read only'
			: ctx.sync === 'on'
				? 'Live'
				: ctx.sync === 'off'
					? online
						? 'Reconnecting…'
						: 'Offline'
					: 'Connecting…'
	);
</script>

<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />
<header class="head bh" class:compact class:quiet>
	<div class="bh-row">
		<h1 class="bh-h1"><span class="bh-name">{b.name}</span></h1>
		<span class="ds-state {phaseTone(b.phase)} bh-phase" data-testid="build-phase"
			>{phaseLabel(b.phase)}</span
		>
		<InfoTip label="About this build">
			{#if kicker}<p class="bh-tip-kicker">{kicker}</p>{/if}
			<div class="bh-tip-list" data-testid="header-details-list">
				{#if prog.printing > 0 || prog.reprint > 0}
					<p>
						{#if prog.printing > 0}<b class="num">{prog.printing}</b> printing{/if}{prog.printing >
							0 && prog.reprint > 0
							? ' · '
							: ''}{#if prog.reprint > 0}<b class="num">{prog.reprint}</b> to reprint{/if}
					</p>
				{/if}
				{#if b.deliveryDate}<p>
						Deliver by <b class="num">{calendarDayLabel(b.deliveryDate)}</b>
					</p>{/if}
				<p>{factFull('parts')}</p>
				<p>{factFull('time')}</p>
				<p>{factFull('filament')}</p>
				<p>{factFull('finish')}</p>
			</div>
		</InfoTip>
		<nav class="bh-facts ds-facts num" aria-label="Build numbers" data-testid="header-kpis">
			{#each facts as f (f.key)}
				<a
					class="bh-fact bh-fact-{f.key}"
					href={resolve('/(app)/builds/[id]/stats', { id: ctx.id })}
					data-testid="header-kpi-{f.key}"
					aria-label="{f.name}. {f.full}. Open Stats"
				>
					{#if f.key === 'parts'}<b>{k.parts.printed}</b> of {k.parts.total} parts
					{:else if f.key === 'time'}{#if timeEst}<b>{timeEst[0].replace(/ h$/, '')}</b> of ~{timeEst[1]}{:else}<b
								>{k.time.label}</b
							> logged{/if}
					{:else if f.key === 'filament'}{#if filEst}<b>{filEst[0]}</b> of ~{filEst[1]}{:else}<b
								>{k.filament.label}</b
							>{/if}
					{:else}finish <b>{k.finish.label}</b>{/if}
				</a>
			{/each}
		</nav>
		<div
			class="sync bh-sync"
			class:on={ctx.sync === 'on'}
			class:off={ctx.sync === 'off'}
			role="status"
			aria-live="polite"
			data-testid="sync-state"
		>
			<span class="dot"></span><span class="sync-t">{syncText}</span>
		</div>
	</div>
	<div class="bh-meter" role="img" aria-label={meterLabel}>
		<i class="bh-m-ok" style="width:{pct(prog.printed)}%"></i><i
			class="bh-m-run"
			style="width:{pct(prog.printing)}%"
		></i><i class="bh-m-bad" style="width:{pct(prog.reprint)}%"></i>
	</div>
</header>

<style>
	/* One line: name, state, tip, then the facts (pushed right) and the live dot. Below it a thin
	   progress bar. Phones: the facts drop to their own line on Overview only (the filament fact
	   stays in the tip, one tap away); other tabs keep just the title line and the bar. */
	.bh {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--sp-4);
		align-items: stretch;
		padding: 0;
	}
	.bh-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2) var(--sp-5);
		min-width: 0;
	}
	.bh-h1 {
		font-size: var(--fs-2xl);
		line-height: 1.15;
		min-width: 0;
	}
	.bh-name {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.bh-tip-kicker {
		color: var(--muted);
		margin-bottom: var(--sp-2);
	}
	.bh-tip-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
	}
	.bh-facts {
		margin-left: auto;
		font-size: var(--fs-md);
		gap: var(--sp-1) 0;
	}
	.bh-fact {
		color: var(--muted);
		text-decoration: none;
		white-space: nowrap;
		border-radius: var(--r-sm);
	}
	.bh-fact b {
		color: var(--ink);
		font-weight: 600;
	}
	.bh-fact:hover {
		text-decoration: underline;
		text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
	}
	.bh-fact:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.bh-fact + .bh-fact::before {
		content: '·';
		margin: 0 var(--sp-4);
		color: var(--muted);
	}
	.bh-sync {
		justify-self: auto;
	}
	.bh-meter {
		display: flex;
		height: 4px;
		border-radius: 2px;
		background: var(--line);
		overflow: hidden;
	}
	.bh-meter i {
		display: block;
		height: 100%;
	}
	.bh-m-ok {
		background: var(--ok);
	}
	.bh-m-run {
		background: var(--run);
	}
	.bh-m-bad {
		background: var(--bad);
	}
	.bh.compact .bh-h1 {
		font-size: var(--fs-xl);
	}
	@media (max-width: 899px) {
		.bh-h1 {
			font-size: var(--fs-xl);
		}
	}
	@media (max-width: 760px) {
		.bh-h1 {
			flex: 0 1 auto;
		}
		/* name + state + tip + live dot share line 1; the facts take line 2. */
		.bh-sync {
			margin-left: auto;
		}
		.bh-facts {
			order: 5;
			flex: 1 0 100%;
			margin-left: 0;
			font-size: var(--fs-sm);
		}
		.bh-fact + .bh-fact::before {
			margin: 0 var(--sp-3);
		}
		.bh-fact-filament {
			display: none;
		}
		.bh .sync-t {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
		/* Tabs other than Overview: no facts line on phones (all of it is in the tip); the Design
		   tab is a work area, so its bar goes too. */
		.bh.quiet .bh-facts,
		.bh.compact .bh-meter {
			display: none;
		}
	}
</style>
