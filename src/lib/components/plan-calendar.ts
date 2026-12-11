/**
 * Print planner: pure helpers for the availability calendar (PlanCalendar.svelte). Dates are 'YYYY-MM-DD'
 * calendar dates; the week is Monday to Sunday in the VIEWER's time zone. Blocks are minutes of the day
 * (0..1440) on the viewer's wall clock, merged across printers. No DB, Svelte or Node imports.
 */
import { summarizeSchedule } from '../domain/schedule-summary.ts';
import {
	attendedIntervals,
	clockIn,
	dateIn,
	isConstrained,
	minutesOf,
	validateOverrideWindows,
	zonedToUtc,
	MAX_OVERRIDE_WINDOWS,
	type OverrideWindow,
	type PrinterSchedule
} from '../domain/schedule-windows.ts';

export const MAX_WEEKS_AHEAD = 8;
export const DEFAULT_FROM_H = 6;
export const DEFAULT_TO_H = 24;
export { MAX_OVERRIDE_WINDOWS };

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Block {
	/** Minutes from midnight, 0..1440. */
	start: number;
	end: number;
}

export interface CalPrinter {
	id: string;
	name: string;
	schedule: PrinterSchedule | null;
}

export type DayState = 'out' | 'changed' | null;

export interface PrinterDay {
	id: string;
	name: string;
	/** False: no weekly hours and no changed days (always attended, not part of the calendar). */
	constrained: boolean;
	blocks: Block[];
	state: DayState;
}

export interface CalDay {
	date: string;
	/** 0 = Sunday. */
	dow: number;
	/** "Wed 10 Dec". */
	label: string;
	past: boolean;
	today: boolean;
	/** Merged availability of every printer that has hours. */
	blocks: Block[];
	/** Every printer with hours is away this day. */
	out: boolean;
	/** At least one printer has a date override. */
	changed: boolean;
	/** The printers with hours do not agree. */
	differs: boolean;
	/** No printer has any hours: someone is assumed to be there all day. */
	always: boolean;
	perPrinter: PrinterDay[];
}

// ---- dates -------------------------------------------------------------------------------------------

function parse(date: string): Date {
	const [y, m, d] = date.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}
function fmt(t: Date): string {
	return t.toISOString().slice(0, 10);
}
export function addDays(date: string, n: number): string {
	const t = parse(date);
	t.setUTCDate(t.getUTCDate() + n);
	return fmt(t);
}
export function dowOf(date: string): number {
	return parse(date).getUTCDay();
}
/** The Monday on or before `date`. */
export function mondayOf(date: string): string {
	return addDays(date, -((dowOf(date) + 6) % 7));
}
/** "Wed 10 Dec". */
export function dayLabel(date: string): string {
	const t = parse(date);
	return `${DOW[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
}
/** "8 Dec – 14 Dec" for the week starting `monday`. */
export function weekLabel(monday: string): string {
	const a = parse(monday);
	const b = parse(addDays(monday, 6));
	const short = (t: Date) => `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
	return `${short(a)} – ${short(b)}`;
}
export function clampWeek(offset: number): number {
	return Math.max(0, Math.min(MAX_WEEKS_AHEAD, offset));
}
/** The seven dates of the week `offset` weeks after the week containing `now` (viewer zone). */
export function weekDates(offset: number, now: number, tz: string): string[] {
	const monday = addDays(mondayOf(dateIn(now, tz)), 7 * clampWeek(offset));
	return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** 'HH:MM'; 1440 reads 24:00 (the end of the day). */
export function fmtMin(min: number): string {
	if (min >= 1440) return '24:00';
	return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
export function blockText(b: Block): string {
	return `${fmtMin(b.start)}–${fmtMin(b.end)}`;
}

// ---- availability ------------------------------------------------------------------------------------

function mergeBlocks(blocks: Block[]): Block[] {
	const sorted = blocks.map((b) => ({ ...b })).sort((a, b) => a.start - b.start || a.end - b.end);
	const out: Block[] = [];
	for (const b of sorted) {
		const prev = out[out.length - 1];
		if (prev && b.start <= prev.end) prev.end = Math.max(prev.end, b.end);
		else out.push(b);
	}
	return out;
}

/** One schedule's attended blocks on `date`, on the viewer's wall clock (cross-midnight windows are cut at the day). */
export function blocksForDate(schedule: PrinterSchedule, date: string, viewerTz: string): Block[] {
	const [y, m, d] = date.split('-').map(Number);
	const from = zonedToUtc(y, m, d, 0, viewerTz);
	const to = zonedToUtc(y, m, d + 1, 0, viewerTz);
	const out: Block[] = [];
	for (const [s, e] of attendedIntervals(schedule, from, to)) {
		const a = minutesOf(clockIn(s, viewerTz)) ?? 0;
		const b = e >= to ? 1440 : (minutesOf(clockIn(e, viewerTz)) ?? 1440);
		if (b > a) out.push({ start: a, end: b });
	}
	return mergeBlocks(out);
}

function stateOn(schedule: PrinterSchedule, date: string): DayState {
	const o = schedule.overrides?.find((x) => x.date === date);
	if (!o) return null;
	return o.windows.length ? 'changed' : 'out';
}

const sig = (blocks: Block[]) => blocks.map((b) => `${b.start}-${b.end}`).join(',');

/** Everything the calendar needs to draw and describe one date. */
export function buildDay(
	printers: readonly CalPrinter[],
	date: string,
	viewerTz: string,
	today: string
): CalDay {
	const perPrinter: PrinterDay[] = printers.map((p) => {
		const constrained = isConstrained(p.schedule);
		return {
			id: p.id,
			name: p.name,
			constrained,
			blocks: constrained && p.schedule ? blocksForDate(p.schedule, date, viewerTz) : [],
			state: constrained && p.schedule ? stateOn(p.schedule, date) : null
		};
	});
	const live = perPrinter.filter((p) => p.constrained);
	const differs =
		live.length > 1 &&
		live.some((p) => sig(p.blocks) !== sig(live[0].blocks) || p.state !== live[0].state);
	return {
		date,
		dow: dowOf(date),
		label: dayLabel(date),
		past: date < today,
		today: date === today,
		blocks: mergeBlocks(live.flatMap((p) => p.blocks)),
		out: live.length > 0 && live.every((p) => p.state === 'out'),
		changed: live.some((p) => p.state != null),
		differs,
		always: live.length === 0,
		perPrinter
	};
}

/** True when at least one printer has weekly hours or changed days: the calendar has something to show. */
export function hasAnyHours(printers: readonly CalPrinter[]): boolean {
	return printers.some((p) => isConstrained(p.schedule));
}

/** "18:00–22:00, 07:00–08:00", "Out" or "No hours". */
export function daySummary(day: CalDay): string {
	if (day.out) return 'Out';
	if (day.always) return 'Always available';
	if (!day.blocks.length) return 'No hours';
	return day.blocks.map(blockText).join(', ');
}

/** The accessible name of a day button: "Wed 10 Dec, 18:00–22:00, changed". */
export function dayAria(day: CalDay): string {
	const parts = [
		day.label,
		day.out || day.always ? daySummary(day).toLowerCase() : daySummary(day)
	];
	if (day.changed && !day.out) parts.push('changed');
	if (day.differs) parts.push('differs by printer');
	if (day.past) parts.push('past');
	return parts.join(', ');
}

// ---- scale and blocks --------------------------------------------------------------------------------

/** The visible hours: 6 to 24, widened to whole hours when a block falls outside. */
export function scaleFor(days: readonly Pick<CalDay, 'blocks'>[]): { from: number; to: number } {
	let from = DEFAULT_FROM_H;
	let to = DEFAULT_TO_H;
	for (const d of days)
		for (const b of d.blocks) {
			from = Math.min(from, Math.floor(b.start / 60));
			to = Math.max(to, Math.ceil(b.end / 60));
		}
	return { from: Math.max(0, from), to: Math.min(24, to) };
}

/** Position of a block on the scale as percentages (start and length). */
export function blockSpan(b: Block, scale: { from: number; to: number }): { a: number; w: number } {
	const span = (scale.to - scale.from) * 60;
	const a = Math.max(0, (b.start - scale.from * 60) / span);
	const e = Math.min(1, (b.end - scale.from * 60) / span);
	return { a: a * 100, w: Math.max(0, e - a) * 100 };
}

/** Hour ticks every 3 hours inside the scale, with their position in percent. */
export function ticks(scale: { from: number; to: number }): { h: number; at: number }[] {
	const out: { h: number; at: number }[] = [];
	for (let h = scale.from; h <= scale.to; h++)
		if (h % 3 === 0) out.push({ h, at: ((h - scale.from) / (scale.to - scale.from)) * 100 });
	return out;
}

// ---- editing -----------------------------------------------------------------------------------------

/**
 * The hours to start editing from: the first printer with hours, as that printer has them for this date
 * (its date override, else the weekly windows starting on this weekday), with the raw HH:MM times.
 */
export function seedWindows(
	printers: readonly CalPrinter[],
	date: string,
	weeklyOnly = false
): OverrideWindow[] {
	const p = printers.find((x) => isConstrained(x.schedule));
	if (!p?.schedule) return [];
	const over = weeklyOnly ? undefined : p.schedule.overrides?.find((o) => o.date === date);
	if (over) return over.windows.map((w) => ({ ...w }));
	const dow = dowOf(date);
	return p.schedule.windows
		.filter((w) => w.days.includes(dow))
		.map((w) => ({ start: w.start, end: w.end }))
		.sort((a, b) => (minutesOf(a.start) ?? 0) - (minutesOf(b.start) ?? 0));
}

/** Check the hours typed for one day; the server's own rules (times, start != end, at most 6 blocks). */
export function checkDayWindows(
	windows: readonly OverrideWindow[]
): { ok: true; windows: OverrideWindow[] } | { ok: false; error: string } {
	if (!windows.length) return { ok: false, error: 'Add hours, or mark the day as out.' };
	if (windows.some((w) => !w.start || !w.end)) return { ok: false, error: 'Fill in both times.' };
	const r = validateOverrideWindows(windows);
	if (!r.ok) return r;
	return r;
}

/** "Not changed for Bench (no weekly hours)": one short line for printers the server skipped. */
export function skippedLine(ids: readonly string[], printers: readonly CalPrinter[]): string {
	if (!ids.length) return '';
	const names = ids.map((id) => printers.find((p) => p.id === id)?.name ?? 'a printer');
	return `Not changed for ${names.join(', ')}: no hours or time zone set. Set their usual hours first.`;
}

/** The weekly hours the "Usual hours" editor starts from: the first printer that has any. */
export function usualSource(printers: readonly CalPrinter[]): PrinterSchedule | null {
	return printers.find((p) => p.schedule?.windows.length)?.schedule ?? null;
}

/** True when the printers' weekly hours are not all the same (a printer with none counts as different). */
export function usualDiffers(printers: readonly CalPrinter[]): boolean {
	if (printers.length < 2) return false;
	const sig = (p: CalPrinter) =>
		JSON.stringify(
			(p.schedule?.windows ?? [])
				.map((w) => `${[...w.days].sort((a, b) => a - b).join('')}|${w.start}|${w.end}`)
				.sort()
		);
	return printers.some((p) => sig(p) !== sig(printers[0]));
}

/** What the editor offers when nobody has weekly hours yet: nothing is saved until Save. */
export const SUGGESTED_WINDOWS = [
	{ days: [1, 2, 3, 4, 5], start: '17:00', end: '22:00' },
	{ days: [0, 6], start: '09:00', end: '22:00' }
];

/**
 * One line for the Plan settings button: "Weekdays 17:00–22:00 · 1 day off this week · 2 builds", or
 * "Not set: always available".
 */
export function hoursSummary(
	printers: readonly CalPrinter[],
	now: number,
	viewerTz: string,
	builds = 1
): string {
	const parts: string[] = [];
	const src = usualSource(printers);
	if (src) parts.push(summarizeSchedule({ windows: src.windows }, now));
	else if (!hasAnyHours(printers)) parts.push('Not set: always available');
	const today = dateIn(now, viewerTz);
	const week = weekDates(0, now, viewerTz).map((d) => buildDay(printers, d, viewerTz, today));
	const off = week.filter((d) => d.out && !d.past).length;
	const chg = week.filter((d) => d.changed && !d.out && !d.past).length;
	if (off) parts.push(`${off} ${off === 1 ? 'day' : 'days'} off this week`);
	if (chg) parts.push(`${chg} ${chg === 1 ? 'day' : 'days'} changed this week`);
	if (builds > 1) parts.push(`${builds} builds`);
	return parts.join(' · ');
}
