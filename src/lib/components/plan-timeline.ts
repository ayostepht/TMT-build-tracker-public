/**
 * Print planner: pure helpers for the Plan view's timeline (PlanTimeline.svelte): the time-to-pixel maths,
 * block layout, axis ticks, attended bands, idle spans, the phone's day agenda and the labels. No DB,
 * Svelte or Node imports; times are epoch ms and every calendar day is taken in `tz`.
 */
import type { PlanLane, PlanRow } from '../domain/planner.ts';
import { zonedParts, zonedToUtc, type PrinterSchedule } from '../domain/schedule-windows.ts';
import type { BuildView } from '../domain/types.ts';
import { durLabel, whenLabel } from './plan-view.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type Zoom = 'day' | 'week' | 'build';
export const ZOOMS: { id: Zoom; label: string }[] = [
	{ id: 'day', label: 'Day' },
	{ id: 'week', label: 'Week' },
	{ id: 'build', label: 'Whole build' }
];
/** Pixels per hour at the fixed zooms ("Whole build" fits the width instead). */
export const PPH: Record<'day' | 'week', number> = { day: 44, week: 7 };
/** Narrowest block drawn, so a short print stays clickable and can be grabbed. */
export const MIN_BLOCK_PX = 12;
/** Idle gaps shorter than this are not shaded. */
export const IDLE_MIN_MS = 15 * 60_000;

// ---- blocks ------------------------------------------------------------------------------------------

export interface TlBlock {
	id: string;
	kind: 'plan' | 'other' | 'run';
	printerId: string;
	start: number;
	end: number;
	/** The planned row (kind plan or other). */
	row?: PlanRow;
	plate: number | null;
	/** Short part name ("Tires"), without "Plate N". */
	name: string;
	/** The plate's main filament colour; null for another build's block. */
	hex: string | null;
	tpu: boolean;
	/** Held on its printer (a plain pin or a manual move). */
	pinned: boolean;
	/** Moved by hand: it has a place in the printer's queue. */
	manual: boolean;
	/** What of the printer's preferences the plate matches ("TPU"); empty = none. */
	prefer: string[];
	buildName?: string;
	/** Running job: 0..100 when the printer reports it. */
	progress?: number | null;
}

export interface TlLane {
	printerId: string;
	name: string;
	blocks: TlBlock[];
	/** Attended intervals (ms); `always` true when the printer has no schedule (no bands, a light wash). */
	attend: [number, number][];
	always: boolean;
	/** Days marked out, as spans. */
	out: [number, number][];
	/** The printer is free but nothing runs on it: waiting for someone. */
	idle: [number, number][];
}

export interface TlInput {
	/** The whole shared plan: every build's rows. */
	lanes: readonly PlanLane[];
	printers: readonly {
		id: string;
		name: string;
		attend: [number, number][];
		busyUntil: number | null;
	}[];
	schedules: Readonly<Record<string, PrinterSchedule | null | undefined>>;
	/** Running job per printer: its plate (when known) and progress. */
	running: Readonly<Record<string, { plate: number | null; progress: number | null } | undefined>>;
	view: Pick<BuildView, 'plates' | 'parts' | 'filaments'>;
	pinned: (row: PlanRow) => boolean;
	now: number;
	tz: string;
}

/** "Wheel Mount Left" from a unit label; "Plate 23" labels pass through. */
export const shortName = (label: string): string =>
	label.replace(/^Plate \d+\s*[·:-]?\s*/i, '').trim();

/** The plate's main filament: the role with the most grams, else the role most of its parts use. */
export function plateColour(
	view: Pick<BuildView, 'plates' | 'parts' | 'filaments'>,
	plate: number
): { hex: string | null; tpu: boolean } {
	const p = view.plates.find((x) => x.number === plate);
	if (!p) return { hex: null, tpu: false };
	const tally = new Map<string, number>();
	for (const [role, g] of Object.entries(p.filamentGrams ?? {})) tally.set(role, g);
	if (!tally.size)
		for (const slug of p.parts) {
			const role = view.parts.find((x) => x.slug === slug)?.role;
			if (role) tally.set(role, (tally.get(role) ?? 0) + 1);
		}
	let best: string | null = null;
	for (const [role, n] of tally) if (best == null || n > tally.get(best)!) best = role;
	const f = best == null ? undefined : view.filaments.find((x) => x.key === best);
	return { hex: f?.hex ?? null, tpu: !!f?.tpu };
}

/** The spans where the printer is free (print end plus changeover) but nothing has started yet. */
export function idleSpans(
	blocks: readonly Pick<TlBlock, 'start' | 'end' | 'row'>[],
	now: number,
	min = IDLE_MIN_MS
): [number, number][] {
	const sorted = [...blocks].sort((a, b) => a.start - b.start);
	const out: [number, number][] = [];
	let free = now;
	for (const b of sorted) {
		if (b.start - free >= min) out.push([free, b.start]);
		free = Math.max(free, b.row?.freeAt ?? b.end);
	}
	return out;
}

/** Days away (override `[]`) as spans in the schedule's own zone, clipped to [from, to]. */
export function outSpans(
	schedule: PrinterSchedule | null | undefined,
	from: number,
	to: number
): [number, number][] {
	const out: [number, number][] = [];
	if (!schedule) return out;
	for (const o of schedule.overrides ?? []) {
		if (o.windows.length) continue;
		const [y, m, d] = o.date.split('-').map(Number);
		const s = zonedToUtc(y, m, d, 0, schedule.tz);
		const e = zonedToUtc(y, m, d + 1, 0, schedule.tz);
		if (e > from && s < to) out.push([Math.max(s, from), Math.min(e, to)]);
	}
	return out;
}

export function buildTimeline(input: TlInput): TlLane[] {
	const { now, view } = input;
	return input.printers.map((p) => {
		const lane = input.lanes.find((l) => l.printerId === p.id);
		const blocks: TlBlock[] = [];
		const run = input.running[p.id];
		if (p.busyUntil != null && p.busyUntil > now)
			blocks.push({
				id: `run:${p.id}`,
				kind: 'run',
				printerId: p.id,
				start: now,
				end: p.busyUntil,
				plate: run?.plate ?? null,
				name: run?.plate != null ? `Plate ${run.plate}` : 'Printing',
				hex: run?.plate != null ? plateColour(view, run.plate).hex : null,
				tpu: false,
				pinned: false,
				manual: false,
				prefer: [],
				progress: run?.progress ?? null
			});
		for (const r of lane?.rows ?? []) {
			const own = !r.buildId;
			const c = own ? plateColour(view, r.plate) : { hex: null, tpu: false };
			blocks.push({
				id: `${r.buildId ?? 'own'}:${r.unitKey}`,
				kind: own ? 'plan' : 'other',
				printerId: p.id,
				start: r.start,
				end: r.end,
				row: r,
				plate: r.plate,
				name: shortName(r.label),
				hex: c.hex,
				tpu: c.tpu,
				// `r.pinned` is not used: the stable re-plan (`planStable`) pins every unit to the printer already shown.
				pinned: own && (!!r.manual || input.pinned(r)),
				manual: own && !!r.manual,
				prefer: own ? (r.preferred ?? []) : [],
				buildName: r.buildName
			});
		}
		blocks.sort((a, b) => a.start - b.start);
		const sched = input.schedules[p.id];
		const horizon = Math.max(now + DAY, ...blocks.map((b) => b.end));
		return {
			printerId: p.id,
			name: p.name,
			blocks,
			attend: p.attend.filter(([s]) => Number.isFinite(s)),
			always: !p.attend.length,
			out: outSpans(sched, now - DAY, horizon + DAY),
			idle: idleSpans(blocks, now)
		};
	});
}

// ---- range, scale, ticks -----------------------------------------------------------------------------

/** The start of the local day containing `ms`. */
export function dayStart(ms: number, tz: string): number {
	const p = zonedParts(ms, tz);
	return zonedToUtc(p.year, p.month, p.day, 0, tz);
}
/** The first local midnight after `ms`. */
export function nextDay(ms: number, tz: string): number {
	const p = zonedParts(ms, tz);
	return zonedToUtc(p.year, p.month, p.day + 1, 0, tz);
}

/** Now to the end of the day the last block ends on (at least a day long). */
export function timelineRange(
	now: number,
	lanes: readonly Pick<TlLane, 'blocks'>[],
	tz: string
): { from: number; to: number } {
	const from = Math.floor(now / HOUR) * HOUR;
	let last = from;
	for (const l of lanes) for (const b of l.blocks) last = Math.max(last, b.end);
	const to = Math.max(nextDay(Math.max(last - 1, from), tz), from + DAY);
	return { from, to };
}

/** Week for a long build, the whole build when it ends within about 10 days. */
export function defaultZoom(from: number, to: number): Zoom {
	return to - from < 10 * DAY ? 'build' : 'week';
}

/** Pixels per hour for a zoom; "Whole build" fits `trackPx`. */
export function pxPerHour(zoom: Zoom, from: number, to: number, trackPx: number): number {
	if (zoom !== 'build') return PPH[zoom];
	const hours = (to - from) / HOUR;
	return Math.max(0.2, trackPx / hours);
}

export const xOf = (ms: number, from: number, pph: number): number => ((ms - from) / HOUR) * pph;

export interface Placed {
	left: number;
	width: number;
}
/** Pixel box of a span on the track; never narrower than MIN_BLOCK_PX. */
export function place(start: number, end: number, from: number, pph: number): Placed {
	const left = xOf(start, from, pph);
	return { left, width: Math.max(MIN_BLOCK_PX, xOf(end, from, pph) - left) };
}

export interface Tick {
	at: number;
	label: string;
	/** A day (or week) boundary: drawn stronger. */
	major: boolean;
}
/** The axis wording used when no locale is given (and the Monday test, which must not depend on one). */
const AXIS_LOCALE = 'en-GB';
const label = (ms: number, tz: string, withMonth: boolean, locale: string = AXIS_LOCALE) =>
	new Intl.DateTimeFormat(locale, {
		weekday: 'short',
		day: 'numeric',
		...(withMonth ? { month: 'short' } : {}),
		timeZone: tz
	}).format(ms);

/** Axis ticks: hours (every 3 h) at Day zoom, days at Week zoom, Mondays (and faint days) for the whole build. */
export function axisTicks(
	from: number,
	to: number,
	zoom: Zoom,
	tz: string,
	pph: number,
	locale?: string
): Tick[] {
	const out: Tick[] = [];
	let d = dayStart(from, tz);
	if (d < from) d = nextDay(d, tz);
	// the first label: "Now" is drawn separately; the day the range starts in is named at its left edge
	out.push({ at: from, label: label(from, tz, true, locale), major: true });
	for (; d < to; d = nextDay(d, tz)) {
		const dow =
			new Intl.DateTimeFormat(AXIS_LOCALE, { weekday: 'short', timeZone: tz }).format(d) === 'Mon';
		if (zoom === 'day') {
			out.push({ at: d, label: label(d, tz, true, locale), major: true });
			for (let h = 3; h < 24; h += 3) {
				const t = d + h * HOUR;
				if (t > from && t < to)
					out.push({ at: t, label: String(h).padStart(2, '0'), major: false });
			}
		} else if (zoom === 'week') {
			out.push({ at: d, label: label(d, tz, dow || pph * 24 > 90, locale), major: dow });
		} else if (dow) out.push({ at: d, label: label(d, tz, true, locale), major: true });
		else if (pph * 24 >= 14) out.push({ at: d, label: '', major: false });
	}
	return out;
}

/** "Plate 23 · Tires" when it fits, "Plate 23", then "23", then nothing. */
export function blockLabel(b: Pick<TlBlock, 'plate' | 'name' | 'kind'>, widthPx: number): string {
	if (b.kind === 'run') return widthPx >= 70 ? `Printing · ${b.name}` : widthPx >= 36 ? b.name : '';
	const n = b.plate;
	if (n == null) return '';
	if (widthPx >= 150 && b.name && b.name !== `Plate ${n}`) return `Plate ${n} · ${b.name}`;
	if (widthPx >= 58) return `Plate ${n}`;
	if (widthPx >= 22) return String(n);
	return '';
}

/** The full sentence for a block (aria-label and tooltip). */
export function blockAria(b: TlBlock, printerName: string, now: number, tz: string): string {
	const what =
		b.kind === 'run'
			? `Printing${b.plate != null ? ` plate ${b.plate}` : ''} on ${printerName}, done ${whenLabel(b.end, now, tz)}${
					b.progress != null ? `, ${Math.round(b.progress)} percent` : ''
				}`
			: `${b.plate != null ? `Plate ${b.plate}` : ''}${b.name && b.name !== `Plate ${b.plate}` ? ` ${b.name}` : ''} on ${printerName}, ${whenLabel(b.start, now, tz)} to ${whenLabel(b.end, now, tz)}, ${durLabel(b.end - b.start)}`;
	const tags = [
		b.manual ? 'moved by hand' : b.pinned ? 'pinned' : '',
		b.prefer?.length ? `preferred here for ${b.prefer.join(', ')}` : '',
		b.kind === 'other' ? `planned for ${b.buildName ?? 'another build'}` : ''
	]
		.filter(Boolean)
		.join(', ');
	return tags ? `${what}, ${tags}` : what;
}

// ---- phone agenda ------------------------------------------------------------------------------------

/** A bar inside one day row; `a` and `w` are percentages of the 24 hour track. */
export interface DayPiece {
	block: TlBlock;
	a: number;
	w: number;
	/** The print started before this day / ends after it (a chevron marks that end). */
	contFromPrev: boolean;
	contToNext: boolean;
}
export interface DayLane {
	printerId: string;
	name: string;
	/** Short tag at the left of the lane, unique among the lanes shown. */
	tag: string;
	pieces: DayPiece[];
	/** Attended and idle spans of the day, as percentages. */
	bands: { a: number; w: number }[];
	idle: { a: number; w: number }[];
	always: boolean;
	out: boolean;
}
export interface DayRow {
	date: number;
	/** The next day's start: the row's track runs from `date` to `end`. */
	end: number;
	label: string;
	today: boolean;
	/** Where "now" falls on this row (percent), only on today's row. */
	nowAt: number | null;
	lanes: DayLane[];
}

/** "Today", "Tomorrow", "Wed 9 Dec". */
export function agendaLabel(day: number, now: number, tz: string): string {
	const today = dayStart(now, tz);
	if (day === today) return 'Today';
	if (day === nextDay(today, tz)) return 'Tomorrow';
	return label(day, tz, true);
}

/** The shortest prefix (1 to 3 letters, else first and last character) of each name that tells the printers apart. */
export function laneTags(names: readonly string[]): string[] {
	return names.map((n, i) => {
		const t = n.trim() || '?';
		for (let k = 1; k <= 3; k++) {
			const pre = t.slice(0, k).toUpperCase();
			const clash = names.some((o, j) => j !== i && o.trim().slice(0, k).toUpperCase() === pre);
			if (!clash) return pre;
		}
		// Names that share a long start ("Printer 2", "Printer 3"): first letter and last character.
		return (t[0] + t.slice(-1)).toUpperCase();
	});
}

/** The phone shows at most this many printer lanes per day; the rest go to the list view. */
export const MAX_DAY_LANES = 6;

/**
 * One row per calendar day from today to the end of the plan, for the phone. Each printer is a thin lane
 * with a 24 hour track; a print is cut at midnight and carries on in the next day's row.
 */
export function dayRows(
	lanes: readonly TlLane[],
	from: number,
	to: number,
	tz: string,
	now: number = from
): DayRow[] {
	const shown = lanes.slice(0, MAX_DAY_LANES);
	const tags = laneTags(shown.map((l) => l.name));
	const rows: DayRow[] = [];
	const today = dayStart(now, tz);
	for (let d = dayStart(from, tz); d < to; d = nextDay(d, tz)) {
		const e = nextDay(d, tz);
		const span = e - d;
		const pct = (ms: number) => ((Math.min(Math.max(ms, d), e) - d) / span) * 100;
		const cut = (spans: readonly [number, number][]) =>
			spans
				.filter(([s, t]) => s < e && t > d)
				.map(([s, t]) => ({ a: pct(s), w: pct(t) - pct(s) }))
				.filter((x) => x.w > 0);
		rows.push({
			date: d,
			end: e,
			label: agendaLabel(d, now, tz),
			today: d === today,
			nowAt: d === today ? pct(now) : null,
			lanes: shown.map((l, i) => ({
				printerId: l.printerId,
				name: l.name,
				tag: tags[i],
				always: l.always,
				out: l.out.some(([s, t]) => s <= d && t >= e),
				bands: cut(l.attend),
				idle: cut(l.idle),
				pieces: l.blocks
					.filter((b) => b.start < e && b.end > d)
					.map((b) => ({
						block: b,
						a: pct(b.start),
						w: Math.max(0.6, pct(b.end) - pct(b.start)),
						contFromPrev: b.start < d,
						contToNext: b.end > e
					}))
			}))
		});
	}
	return rows;
}

/** Dark ink on a light colour and the reverse (relative luminance of a #rrggbb colour). */
export function inkOn(hex: string | null): 'dark' | 'light' {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
	if (!m) return 'dark';
	const n = parseInt(m[1], 16);
	const lin = (c: number) => {
		const v = c / 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	return l > 0.35 ? 'dark' : 'light';
}
