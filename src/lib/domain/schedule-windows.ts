/**
 * Print planner, Phase 3a: a printer's weekly "when can someone be here?" windows, expanded into absolute
 * intervals (docs/dev/plans/print-planner.md 3a, 3d). Pure ECMAScript (`Intl.DateTimeFormat` with the
 * stored IANA zone); no DB, Svelte or Node imports.
 *
 * Days are JS weekdays: 0 = Sunday ... 6 = Saturday. A window belongs to the day it STARTS on; an `end`
 * earlier than `start` (22:00 to 06:00) runs past midnight into the next day. `end` equal to `start` is
 * refused. Start is inclusive, end exclusive.
 *
 * Date overrides (`overrides`) sit on top of the weekly windows: a calendar date (in the schedule's own
 * zone) with its own window list. An empty list means away all day; a non-empty list REPLACES that
 * date's weekly windows. Overrides follow the same midnight rule as weekly windows: an override window
 * belongs to the date it starts on, and an `end` earlier than `start` runs into the next day. An
 * override replaces only the windows that START on its date, so a window that began the evening before
 * and crosses midnight into an away day still runs to its end.
 */
import { validatePrefs, type PrinterPrefs } from './printer-prefs.ts';

export interface ScheduleWindow {
	/** Weekdays the window starts on, 0 = Sunday ... 6 = Saturday. */
	days: number[];
	/** 'HH:MM' local time in the schedule's zone. */
	start: string;
	/** 'HH:MM' local time; earlier than `start` means the next day. */
	end: string;
}

/** One time range of a date override: like a weekly window without the days. */
export interface OverrideWindow {
	/** 'HH:MM' local time in the schedule's zone. */
	start: string;
	/** 'HH:MM' local time; earlier than `start` means the next day. */
	end: string;
}

/** What happens on one calendar date, instead of the weekly windows. */
export interface ScheduleOverride {
	/** 'YYYY-MM-DD', a calendar date in the schedule's own zone. */
	date: string;
	/** [] = away all day; otherwise these windows replace the date's weekly windows. */
	windows: OverrideWindow[];
}

export interface PrinterSchedule {
	/** IANA zone, e.g. 'America/Chicago'. */
	tz: string;
	windows: ScheduleWindow[];
	/**
	 * Date-specific overrides, sorted by date, one per date. A printer with no weekly windows but with
	 * overrides stays always attended except on the override dates (see `attendedIntervals`).
	 */
	overrides?: ScheduleOverride[];
	/** Filament slots the printer has (default: the catalog's). */
	slots?: number;
	/**
	 * The printer may print TPU. Three states: `true`, `false`, or absent = "not set" (a `tpu: null` in a save
	 * removes the key). Not set falls back to the catalog default (`PlanInputPrinter.tpu`); with none either,
	 * the planner still places TPU plates and adds the caveat "TPU not confirmed". Only `false` refuses them.
	 */
	tpu?: boolean;
	/** Minutes between one print ending and the next starting (default 10). */
	changeoverMin?: number;
	/** Soft preferences ("prefer TPU on this one"); see `printer-prefs.ts`. Absent = none. */
	prefer?: PrinterPrefs;
}

export const MAX_WINDOWS = 14;
export const MAX_OVERRIDES = 120;
export const MAX_OVERRIDE_WINDOWS = 6;
/** Overrides older than this many days are dropped when a schedule is written. */
export const OVERRIDE_KEEP_DAYS = 7;
export const DEFAULT_CHANGEOVER_MIN = 10;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function minutesOf(hhmm: string): number | null {
	const m = HHMM.exec(hhmm);
	return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function validZone(tz: unknown): tz is string {
	if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written 'YYYY-MM-DD' (no 2026-02-30). */
export function validDate(d: unknown): d is string {
	if (typeof d !== 'string') return false;
	const m = DATE.exec(d);
	if (!m) return false;
	const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	return t.toISOString().slice(0, 10) === d && Number(m[1]) >= 2000;
}

/** 'YYYY-MM-DD' of `ms` on the wall clock of `tz`. */
export function dateIn(ms: number, tz: string): string {
	const p = zonedParts(ms, tz);
	return ymd(p.year, p.month, p.day);
}

function ymd(y: number, m: number, d: number): string {
	return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The oldest date an override may have on write: today in `tz` minus OVERRIDE_KEEP_DAYS. */
export function overrideCutoff(tz: string, now: number): string {
	const p = zonedParts(now, tz);
	const t = new Date(Date.UTC(p.year, p.month - 1, p.day - OVERRIDE_KEEP_DAYS));
	return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Check and normalise one override's window list (sorted by start). */
export function validateOverrideWindows(
	raw: unknown
): { ok: true; windows: OverrideWindow[] } | { ok: false; error: string } {
	if (!Array.isArray(raw)) return { ok: false, error: 'windows must be a list.' };
	if (raw.length > MAX_OVERRIDE_WINDOWS)
		return { ok: false, error: `At most ${MAX_OVERRIDE_WINDOWS} windows on one date.` };
	const windows: OverrideWindow[] = [];
	for (const [i, w] of raw.entries()) {
		const n = i + 1;
		if (!w || typeof w !== 'object') return { ok: false, error: `Window ${n} is not an object.` };
		const o = w as Record<string, unknown>;
		const a = typeof o.start === 'string' ? minutesOf(o.start) : null;
		const b = typeof o.end === 'string' ? minutesOf(o.end) : null;
		if (a == null || b == null)
			return { ok: false, error: `Window ${n}: times are HH:MM (00:00 to 23:59).` };
		if (a === b) return { ok: false, error: `Window ${n}: start and end are the same time.` };
		windows.push({ start: o.start as string, end: o.end as string });
	}
	windows.sort(
		(x, y) => minutesOf(x.start)! - minutesOf(y.start)! || minutesOf(x.end)! - minutesOf(y.end)!
	);
	return { ok: true, windows };
}

export type ScheduleCheck = { ok: true; schedule: PrinterSchedule } | { ok: false; error: string };

/**
 * Check and normalise a schedule (days sorted and unique, unknown keys dropped). Overrides: strict dates,
 * one per date (the last wins), sorted by date, at most MAX_OVERRIDES, and any more than
 * OVERRIDE_KEEP_DAYS days before `now` (today in the schedule's zone) are dropped.
 */
export function validateSchedule(input: unknown, now: number = Date.now()): ScheduleCheck {
	const bad = (error: string): ScheduleCheck => ({ ok: false, error });
	if (!input || typeof input !== 'object' || Array.isArray(input))
		return bad('The schedule must be an object.');
	const s = input as Record<string, unknown>;
	if (!validZone(s.tz))
		return bad('Time zone is not a known IANA zone (for example America/Chicago).');
	if (!Array.isArray(s.windows)) return bad('windows must be a list.');
	if (s.windows.length > MAX_WINDOWS) return bad(`At most ${MAX_WINDOWS} windows.`);
	const windows: ScheduleWindow[] = [];
	for (const [i, raw] of s.windows.entries()) {
		const n = i + 1;
		if (!raw || typeof raw !== 'object') return bad(`Window ${n} is not an object.`);
		const w = raw as Record<string, unknown>;
		if (!Array.isArray(w.days) || !w.days.length) return bad(`Window ${n}: pick at least one day.`);
		if (!w.days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))
			return bad(`Window ${n}: days are 0 (Sunday) to 6 (Saturday).`);
		const a = typeof w.start === 'string' ? minutesOf(w.start) : null;
		const b = typeof w.end === 'string' ? minutesOf(w.end) : null;
		if (a == null || b == null) return bad(`Window ${n}: times are HH:MM (00:00 to 23:59).`);
		if (a === b) return bad(`Window ${n}: start and end are the same time.`);
		windows.push({
			days: [...new Set(w.days as number[])].sort((x, y) => x - y),
			start: w.start as string,
			end: w.end as string
		});
	}
	const out: PrinterSchedule = { tz: s.tz, windows };
	if (s.overrides != null) {
		if (!Array.isArray(s.overrides)) return bad('overrides must be a list.');
		const byDate = new Map<string, OverrideWindow[]>();
		for (const [i, raw] of s.overrides.entries()) {
			const n = i + 1;
			if (!raw || typeof raw !== 'object') return bad(`Override ${n} is not an object.`);
			const o = raw as Record<string, unknown>;
			if (!validDate(o.date)) return bad(`Override ${n}: the date is YYYY-MM-DD.`);
			const w = validateOverrideWindows(o.windows);
			if (!w.ok) return bad(`Override ${n}: ${w.error}`);
			byDate.set(o.date, w.windows); // the last one for a date wins
		}
		const cutoff = overrideCutoff(s.tz, now);
		const list = [...byDate.entries()]
			.filter(([date]) => date >= cutoff)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([date, windows]) => ({ date, windows }));
		if (list.length > MAX_OVERRIDES) return bad(`At most ${MAX_OVERRIDES} date overrides.`);
		if (list.length) out.overrides = list;
	}
	if (s.slots != null) {
		if (!Number.isInteger(s.slots) || (s.slots as number) < 1 || (s.slots as number) > 16)
			return bad('slots must be a whole number from 1 to 16.');
		out.slots = s.slots as number;
	}
	if (s.tpu != null) {
		if (typeof s.tpu !== 'boolean') return bad('tpu must be true or false.');
		out.tpu = s.tpu;
	}
	if (s.changeoverMin != null) {
		if (
			typeof s.changeoverMin !== 'number' ||
			!Number.isFinite(s.changeoverMin) ||
			s.changeoverMin < 0 ||
			s.changeoverMin > 240
		)
			return bad('changeoverMin must be 0 to 240 minutes.');
		out.changeoverMin = s.changeoverMin;
	}
	if (s.prefer != null) {
		const c = validatePrefs(s.prefer);
		if (!c.ok) return bad(c.error);
		if (c.prefs) out.prefer = c.prefs;
	}
	return { ok: true, schedule: out };
}

// ---- zone arithmetic -------------------------------------------------------------------------------

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function numericFormat(tz: string): Intl.DateTimeFormat {
	let f = fmtCache.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone: tz,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric'
		});
		fmtCache.set(tz, f);
	}
	return f;
}

export interface ZonedParts {
	year: number;
	month: number; // 1..12
	day: number;
	hour: number;
	minute: number;
	second: number;
}

export function zonedParts(ms: number, tz: string): ZonedParts {
	const o: Record<string, number> = {};
	for (const p of numericFormat(tz).formatToParts(new Date(ms)))
		if (p.type !== 'literal') o[p.type] = Number(p.value);
	return {
		year: o.year,
		month: o.month,
		day: o.day,
		hour: o.hour % 24,
		minute: o.minute,
		second: o.second
	};
}

/** Offset of `tz` from UTC at `ms`, in ms (Chicago in winter: -6 h). */
function offsetAt(ms: number, tz: string): number {
	const p = zonedParts(ms, tz);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which the wall clock of `tz` reads year-month-day hour:minute (`day` may overflow:
 * 32 means the next month). A time that does not exist (spring forward) lands an hour later; a time
 * that happens twice (fall back) takes the first.
 */
export function zonedToUtc(
	year: number,
	month: number,
	day: number,
	minuteOfDay: number,
	tz: string
): number {
	const guess = Date.UTC(year, month - 1, day, 0, minuteOfDay);
	const o1 = offsetAt(guess, tz);
	const t = guess - o1;
	const o2 = offsetAt(t, tz);
	if (o2 === o1) return t; // also the first of a time read twice (fall back)
	const t2 = guess - o2;
	// the offset changed in between: t2 is right when that wall time exists under the new offset;
	// otherwise it falls in the skipped hour (spring forward) and lands after the gap
	return offsetAt(t2, tz) === o2 ? t2 : t;
}

/**
 * Absolute `[start, end)` intervals (ms) when someone can be at the printer, clipped to
 * `[fromMs, toMs]`, sorted and merged (touching windows become one).
 *
 * Each calendar day is taken in the schedule's own zone (so overrides and weekly windows survive DST). A
 * day with an override uses the override's windows (none = away) instead of the weekly windows that
 * start on it; other days use the weekly windows for their weekday. A printer with overrides but no weekly
 * windows is always attended on every day that has no override (a printer with neither is `[]` here and
 * means "always attended" to the callers; see `isConstrained`).
 */
export function attendedIntervals(
	schedule: Pick<PrinterSchedule, 'tz' | 'windows' | 'overrides'>,
	fromMs: number,
	toMs: number
): [number, number][] {
	const overrides = new Map((schedule.overrides ?? []).map((o) => [o.date, o.windows]));
	const alwaysExceptOverrides = !schedule.windows.length && overrides.size > 0;
	if (!(toMs > fromMs) || (!schedule.windows.length && !overrides.size)) return [];
	const { tz } = schedule;
	const first = zonedParts(fromMs, tz);
	const last = zonedParts(toMs, tz);
	// calendar days from the day before `from` (a window may still be running) to the day of `to`
	const startDay = Date.UTC(first.year, first.month - 1, first.day) - 86400_000;
	const endDay = Date.UTC(last.year, last.month - 1, last.day);
	const raw: [number, number][] = [];
	const add = (s: number, e: number) => {
		const cs = Math.max(s, fromMs);
		const ce = Math.min(e, toMs);
		if (ce > cs) raw.push([cs, ce]);
	};
	for (let d = startDay; d <= endDay; d += 86400_000) {
		const cal = new Date(d);
		const y = cal.getUTCFullYear();
		const m = cal.getUTCMonth() + 1;
		const dom = cal.getUTCDate();
		const dow = cal.getUTCDay();
		const over = overrides.get(ymd(y, m, dom));
		if (!over && alwaysExceptOverrides) {
			add(zonedToUtc(y, m, dom, 0, tz), zonedToUtc(y, m, dom + 1, 0, tz)); // the whole calendar day
			continue;
		}
		const todays: { start: string; end: string }[] =
			over ?? schedule.windows.filter((w) => w.days.includes(dow));
		for (const w of todays) {
			const a = minutesOf(w.start);
			const b = minutesOf(w.end);
			if (a == null || b == null || a === b) continue;
			add(
				zonedToUtc(y, m, dom, a, tz),
				b > a ? zonedToUtc(y, m, dom, b, tz) : zonedToUtc(y, m, dom + 1, b, tz)
			);
		}
	}
	raw.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
	const out: [number, number][] = [];
	for (const iv of raw) {
		const prev = out[out.length - 1];
		if (prev && iv[0] <= prev[1]) prev[1] = Math.max(prev[1], iv[1]);
		else out.push([iv[0], iv[1]]);
	}
	return out;
}

/**
 * True when the schedule limits attended time at all (weekly windows or date overrides). False means
 * always attended, whatever `attendedIntervals` returns.
 */
export function isConstrained(
	schedule: Pick<PrinterSchedule, 'windows' | 'overrides'> | null | undefined
): boolean {
	return !!schedule && (schedule.windows.length > 0 || (schedule.overrides?.length ?? 0) > 0);
}

/**
 * First attended instant at or after `t`: `t` itself inside an interval, or always when `attend` is empty
 * (no schedule = always attended). Infinity when `t` is past the last interval.
 */
export function firstAttended(attend: readonly (readonly [number, number])[], t: number): number {
	if (!attend.length) return t;
	for (const [s, e] of attend) {
		if (t < s) return s;
		if (t < e) return t;
	}
	return Infinity;
}

// ---- display helpers (used by the planner's one-line reasons) ---------------------------------------

/** 'HH:MM' on the wall clock of `tz`. */
export function clockIn(ms: number, tz: string): string {
	const p = zonedParts(ms, tz);
	return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** 'YYYY-M-D' of `ms` in `tz`, to compare calendar days. */
export function dayKeyIn(ms: number, tz: string): string {
	const p = zonedParts(ms, tz);
	return `${p.year}-${p.month}-${p.day}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function weekdayIn(ms: number, tz: string): string {
	const p = zonedParts(ms, tz);
	return WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
}
