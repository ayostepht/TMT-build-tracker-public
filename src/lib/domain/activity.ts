import { fmt, fmtHM, fmtSpools } from './format.ts';
import { filamentLabel } from './labels.ts';
import { phaseLabel } from './phase-labels.ts';
import type { ActivityItem, BuildView } from './types.ts';

type Names = Pick<BuildView, 'parts' | 'filaments' | 'members' | 'runs'> &
	Partial<Pick<BuildView, 'variantGroups'>>;
type Obj = Record<string, unknown>;

// Link markers travel inside the plain strings built below and are split into segments at the end.
// They use control characters, which are stripped from every user-supplied string first.
const OPEN = '\u0001';
const MID = '\u0002';
const CLOSE = '\u0003';
// eslint-disable-next-line no-control-regex
const clean = (v: string): string => v.replace(/[\u0001-\u0003]/g, '');
const mark = (kind: 'plate' | 'part' | 'note', ref: string | number, text: string): string =>
	`${OPEN}${kind}:${ref}${MID}${clean(text)}${CLOSE}`;
const plateRef = (n: number): string => mark('plate', n, `plate ${n}`);

/**
 * A piece of an activity sentence; `plate` / `part` (slug) mark the pieces that can link to the
 * Print tab. `full` is set on a quoted note that was shortened: `text` is what to show, `full` the
 * whole note.
 */
export interface Segment {
	text: string;
	plate?: number;
	part?: string;
	full?: string;
}

const MARKED = new RegExp(`${OPEN}(plate|part|note):([^${MID}]*)${MID}([^${CLOSE}]*)${CLOSE}`, 'g');

/** Longest note shown in a sentence before it is cut with an ellipsis. */
export const ACTIVITY_NOTE_SHOWN = 60;

/** A quoted run note, cut to `ACTIVITY_NOTE_SHOWN` characters; the whole text rides along as `full`. */
function noteText(note: string): string {
	const one = note.replace(/\s+/g, ' ').trim();
	if (one.length <= ACTIVITY_NOTE_SHOWN) return `"${clean(one)}"`;
	const cut = one.slice(0, ACTIVITY_NOTE_SHOWN).trimEnd();
	return mark('note', one, `"${cut}…"`);
}

function toSegments(s: string): Segment[] {
	const out: Segment[] = [];
	let at = 0;
	for (const m of s.matchAll(MARKED)) {
		if (m.index > at) out.push({ text: s.slice(at, m.index) });
		out.push(
			m[1] === 'plate'
				? { text: m[3], plate: Number(m[2]) }
				: m[1] === 'note'
					? { text: m[3], full: `"${m[2]}"` }
					: { text: m[3], part: m[2] }
		);
		at = m.index + m[0].length;
	}
	if (at < s.length) out.push({ text: s.slice(at) });
	return out;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? clean(v) || null : null);
const obj = (v: unknown): Obj | null =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** How many pieces a payload's `comps` list names (whole numbers only); 0 for none. */
const pieceCount = (v: unknown): number =>
	Array.isArray(v) ? v.filter((x) => typeof x === 'number' && Number.isInteger(x)).length : 0;
/** The strings of a payload list, control characters stripped. */
const strList = (v: unknown): string[] =>
	Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' && clean(x) ? [clean(x)] : [])) : [];
const pieces = (n: number): string => `${n} piece${n === 1 ? '' : 's'}`;

function list(items: string[]): string {
	if (items.length <= 1) return items[0] ?? '';
	if (items.length === 2) return `${items[0]} and ${items[1]}`;
	return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** " and set Handle Left back to To print" for the `recomputed` payload of run edits and deletes. */
function recomputedText(v: unknown, part: (slug: unknown) => string): string {
	if (!Array.isArray(v)) return '';
	const items = v
		.filter((x): x is Obj => typeof x === 'object' && x !== null && typeof x.to === 'string')
		.map((x) => `${part(x.slug)} ${x.to === 'To print' ? 'back to ' : 'to '}${x.to as string}`);
	return items.length ? ` and set ${list(items)}` : '';
}

/**
 * One human sentence for an activity row, using part / filament names from the
 * view rather than slugs. Kinds are the ones written by the server
 * (src/lib/server/builds/actions.ts and create.ts); unknown kinds fall back to a
 * generic line so old or future rows never break the list.
 */
export function describeActivity(a: ActivityItem, view: Names): string {
	return describeActivitySegments(a, view)
		.map((x) => x.text)
		.join('');
}

/**
 * The same sentence as `describeActivity`, split so plate references ("plate 13")
 * and part names that exist in the view can be linked. "a part" / "some parts"
 * fallbacks and unknown slugs stay plain text.
 */
export function describeActivitySegments(a: ActivityItem, view: Names): Segment[] {
	return toSegments(describeMarked(a, view));
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 'YYYY-MM-DD' as "Fri 12 Dec" (a calendar day: no zone). Null when it is not that shape. */
function backOnLabel(d: string): string | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
	if (!m) return null;
	const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	if (Number.isNaN(t.getTime())) return null;
	return `${WEEKDAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
}

function describeMarked(a: ActivityItem, view: Names): string {
	const s = describeKind(a, view);
	// A finished build with something to print again moves back to printing in the same row.
	return a.payload?.reopened === true ? `${s}, and the build moved back to the printing phase` : s;
}

function describeKind(a: ActivityItem, view: Names): string {
	const p: Obj = a.payload ?? {};
	const who = clean(a.userName ?? (typeof p.by === 'string' && p.by ? p.by : 'Someone'));
	const part = (slug: unknown) => {
		const x = view.parts.find((y) => y.slug === slug);
		return x ? mark('part', x.slug, x.name) : 'a part';
	};
	const parts = (slugs: unknown) =>
		Array.isArray(slugs) && slugs.length ? list(slugs.map((s) => part(s))) : 'some parts';
	const fil = (role: unknown) => {
		const f = view.filaments.find((x) => x.key === role);
		return f ? clean(filamentLabel(f)) : clean(str(role) ?? 'a filament');
	};

	switch (a.kind) {
		case 'build.create':
			return p.draft ? `${who} started this draft` : `${who} started this build`;
		case 'build.promote':
			return `${who} turned this draft into a build`;
		case 'build.update': {
			const bits: string[] = [];
			if ('name' in p) bits.push(`renamed it to "${str(p.name) ?? ''}"`);
			if ('phase' in p) bits.push(`moved it to ${phaseLabel(str(p.phase) ?? '')}`);
			if ('recipient' in p) bits.push(p.recipient ? `set the recipient` : `cleared the recipient`);
			if ('hospital' in p) bits.push(p.hospital ? `set the hospital` : `cleared the hospital`);
			if ('deliveryDate' in p)
				bits.push(
					p.deliveryDate
						? `set the delivery date to ${str(p.deliveryDate)}`
						: `cleared the delivery date`
				);
			return bits.length ? `${who} ${list(bits)}` : `${who} edited the build details`;
		}
		case 'build.move':
			return str(p.toName)
				? `${who} moved this build to ${str(p.toName)}`
				: `${who} moved this build to a team`;
		case 'build.variant': {
			const g = view.variantGroups?.find((x) => x.key === p.group);
			const o = g?.options.find((x) => x.key === p.to);
			const gName = g?.name ?? str(p.groupName) ?? 'an option';
			const oName = o?.name ?? str(p.toName) ?? 'another option';
			return `${who} switched ${gName} to ${oName}`;
		}
		case 'part.status': {
			const to = str(p.to);
			return to
				? `${who} set ${part(p.slug)} to ${to}`
				: `${who} changed the status of ${part(p.slug)}`;
		}
		case 'part.skip':
		case 'part.restore': {
			const skip = a.kind === 'part.skip';
			const pl = obj(p.plate);
			const n = pl ? num(pl.number) : null;
			const names = strList(p.names);
			const what = n !== null ? plateRef(n) : names.length ? list(names) : 'a part';
			return skip
				? `${who} marked ${what} as not printing`
				: `${who} brought ${what} back into the build`;
		}
		case 'custom.add': {
			const plates = Array.isArray(p.plates)
				? p.plates.filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
				: [];
			const replaced = strList(p.replaced);
			return `${who} added the custom piece "${str(p.name) ?? 'a custom piece'}"${str(p.fileName) ? ` (${str(p.fileName)})` : ''}${plates.length ? ` on ${list(plates.map(plateRef))}` : ''}${replaced.length ? `, replacing ${list(replaced)}` : ''}`;
		}
		case 'custom.remove': {
			const restored = strList(p.restored);
			return `${who} removed the custom piece "${str(p.name) ?? 'a custom piece'}"${restored.length ? ` and brought back ${list(restored)}` : ''}`;
		}
		case 'custom.rename':
			return `${who} renamed the custom part "${str(p.from) ?? 'a custom part'}" to "${str(p.name) ?? 'a new name'}"`;
		// `changes`: [{ part: name, from: role key, to: role key }]
		case 'custom.recolor': {
			const bits = (Array.isArray(p.changes) ? p.changes : [])
				.map((x) => obj(x))
				.filter((x): x is Obj => !!x)
				.map((x) => `"${str(x.part) ?? 'a part'}" from ${fil(x.from)} to ${fil(x.to)}`);
			return `${who} changed the color of ${bits.length ? list(bits) : `the custom piece "${str(p.name) ?? 'a custom piece'}"`}`;
		}
		case 'part.grams': {
			const g = num(p.manualGrams);
			return g !== null
				? `${who} set the weight of ${part(p.slug)} to ${fmt(g)} g`
				: `${who} cleared the entered weight of ${part(p.slug)}`;
		}
		case 'part.update': {
			const bits: string[] = [];
			if (p.comps) bits.push('ticked off components');
			if ('assigneeUserId' in p) {
				const m = view.members.find((x) => x.userId === p.assigneeUserId);
				bits.push(m ? `assigned it to ${clean(m.name)}` : 'cleared the assignee');
			}
			return `${who} updated ${part(p.slug)}${bits.length ? ` (${list(bits)})` : ''}`;
		}
		case 'printing.start': {
			// Some pieces of one part ("Print some pieces…"): "3 pieces of Harness and Straps".
			const n = pieceCount(p.comps);
			const what =
				n && Array.isArray(p.slugs) && p.slugs.length === 1
					? `${pieces(n)} of ${part(p.slugs[0])}`
					: parts(p.slugs);
			const pn = num(p.plateNumber);
			const where = pn !== null && !n ? ` (${plateRef(pn)})` : '';
			return str(p.printer)
				? `${who} put ${what}${where} on ${str(p.printer)}`
				: `${who} put ${what}${where} on the printer`;
		}
		case 'plate.pieces': {
			// Which pieces of a part are on which plate: payload `counts` = { plateNumber: pieceCount }.
			const counts = obj(p.counts);
			const bits = counts
				? Object.entries(counts)
						.filter(([k, v]) => /^\d+$/.test(k) && typeof v === 'number')
						.map(([k, v]) => `${plateRef(Number(k))} has ${pieces(v as number)}`)
				: [];
			return bits.length
				? `${who} set which pieces of ${part(p.slug)} are on each plate: ${list(bits)}`
				: `${who} cleared the pieces per plate of ${part(p.slug)}; each plate prints the whole part again`;
		}
		case 'printing.stop':
			return `${who} took ${parts(p.slugs)} off the printer${num(p.unlinkedJobs) ? '; the running print is no longer linked to it' : ''}`;
		case 'printing.pieces': {
			// "Change…" on the Now printing card of a plate of copies: how many are on this print.
			const n = num(p.count) ?? 0;
			const of = num(p.of);
			return `${who} changed the print to ${n}${of ? ` of ${of}` : ''} ${n === 1 ? 'piece' : 'pieces'} of ${parts(p.slugs)}`;
		}
		case 'printing.setStart':
			return `${who} changed the print start time for ${parts(p.slugs)}`;
		case 'printing.setEstimate': {
			const s = num(p.seconds);
			return s === null
				? `${who} cleared the time estimate for ${parts(p.slugs)}`
				: `${who} set the time estimate for ${parts(p.slugs)} to ${fmtHM(s)}`;
		}
		case 'run.add':
		case 'run.update':
		case 'run.delete':
		case 'run.undo': {
			const result = (str(p.result) ?? 'print').toLowerCase();
			const adj = result === 'success' ? 'successful' : result === 'failed' ? 'failed' : result;
			const plate = num(p.plateNumber);
			const nPieces = pieceCount(p.comps);
			const target =
				nPieces && p.partSlug
					? `${pieces(nPieces)} of ${part(p.partSlug)}${plate !== null ? ` (${plateRef(plate)})` : ''}`
					: plate !== null
						? plateRef(plate)
						: Array.isArray(p.partSlugs) && p.partSlugs.length
							? parts(p.partSlugs)
							: p.partSlug
								? part(p.partSlug)
								: 'a part';
			const split = p.split === true;
			if (a.kind === 'run.undo')
				return split
					? `${who} undid a partial print of ${target} (both of its logs)`
					: `${who} undid a ${adj} print of ${target}`;
			if (a.kind === 'run.update') {
				const bits: string[] = [];
				if ('result' in p) bits.push(`the result to ${(str(p.result) ?? 'unknown').toLowerCase()}`);
				if ('date' in p) bits.push(`the date to ${str(p.date) ?? 'unknown'}`);
				if ('newPartSlug' in p) bits.push(`the part to ${part(p.newPartSlug)}`);
				if ('grams' in p) bits.push('the grams');
				if ('hours' in p) bits.push('the hours');
				if ('printer' in p) bits.push('the printer');
				if ('note' in p) bits.push('the note');
				return `${who} edited a print log of ${target}${bits.length ? ` (changed ${list(bits)})` : ''}${recomputedText(p.recomputed, part)}`;
			}
			if (a.kind === 'run.delete')
				return `${who} deleted a ${adj} print of ${target} from the log${recomputedText(p.recomputed, part)}`;
			if (split) {
				// A Partial with per-part results: one sentence for the printed and the failed half.
				const ok = Array.isArray(p.kept) ? p.kept : [];
				const lost = Array.isArray(p.lost) ? p.lost : [];
				const kg = num(p.keptGrams);
				const lg = num(p.lostGrams);
				const on = str(p.printer);
				return `${who} logged a partial print of ${target}${on ? ` on ${on}` : ''}: ${parts(ok)} printed${kg !== null ? ` (${fmt(kg)} g)` : ''}, ${parts(lost)} flagged for reprint${lg !== null ? ` (${fmt(lg)} g lost)` : ''}`;
			}
			let grams = num(p.grams);
			if (grams === null) grams = view.runs.find((r) => r.id === p.runId)?.grams ?? null;
			const on = str(p.printer);
			// The note lives on the run (the payload carries no text); a deleted run shows none.
			const note = str(view.runs.find((r) => r.id === p.runId)?.note);
			return `${who} logged a ${adj} print of ${target}${on ? ` on ${on}` : ''}${grams !== null ? ` · ${fmt(grams)} g` : ''}${note ? ` · ${noteText(note)}` : ''}`;
		}
		case 'plate.slicer': {
			const n = num(p.number);
			const label = n !== null ? plateRef(n) : 'a plate';
			if ('manualEstSeconds' in p) {
				const s = num(p.manualEstSeconds);
				return s !== null
					? `${who} set the slicer time of ${label} to ${fmtHM(s)}`
					: `${who} cleared the slicer time of ${label}`;
			}
			const g = num(p.slicerGrams);
			if (g !== null) return `${who} set the slicer weight of ${label} to ${fmt(g)} g`;
			if (p.slicerGrams === null) return `${who} cleared the slicer weight of ${label}`;
			return `${who} updated the slicer weights of ${label}`;
		}
		case 'plate.runs': {
			const n = num(p.number);
			const label = n !== null ? plateRef(n) : 'a plate';
			const to = num(p.to);
			const from = num(p.from);
			const prints = (k: number) => `${k} print${k === 1 ? '' : 's'}`;
			if (to === null) return `${who} changed the number of prints of ${label}`;
			return `${who} changed ${label} to ${prints(to)}${from !== null ? ` (was ${from})` : ''}${recomputedText(p.recomputed, part)}`;
		}
		case 'plates.layout': {
			const n = num(p.convertedRuns) ?? 0;
			return `${who} switched the plates to MakeGood's ${str(p.name) ?? 'selected'} profile (${num(p.plates) ?? 0} plates)${n ? ` and converted ${n} print log${n === 1 ? '' : 's'} to part logs` : ''}`;
		}
		case 'build.printer': {
			const n = str(p.name);
			return n
				? `${who} set the printer to ${n} (${num(p.bedX) ?? '?'}×${num(p.bedY) ?? '?'} mm bed)`
				: `${who} cleared the printer`;
		}
		case 'plan.assign': {
			const nums = Array.isArray(p.plates)
				? p.plates.filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
				: [];
			const what = nums.length ? list(nums.map(plateRef)) : 'some plates';
			const printer = str(p.printer);
			if (p.cleared === true || !printer) return `${who} cleared the planned printer of ${what}`;
			return `${who} planned ${what} for ${printer}`;
		}
		case 'plan.apply': {
			const n = num(p.count) ?? 0;
			const where = strList(p.printers);
			return `${who} accepted the plan for ${n} plate${n === 1 ? '' : 's'}${where.length ? ` (${list(where)})` : ''}`;
		}
		case 'plan.move': {
			const n = num(p.plate);
			const label = n !== null ? plateRef(n) : 'a plate';
			const printer = str(p.printer) ?? 'a printer';
			const after = num(p.afterPlate);
			const place =
				p.next === true || after === null
					? 'next'
					: `after ${plateRef(after)}${str(p.afterBuild) ? ` of ${str(p.afterBuild)}` : ''}`;
			return `${who} moved ${label} to ${printer}, ${place}`;
		}
		case 'plan.unpin': {
			const nums = Array.isArray(p.plates)
				? p.plates.filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
				: [];
			const what = nums.length ? list(nums.map(plateRef)) : 'some plates';
			return p.cleared === true
				? `${who} cleared the pin and planned printer of ${what}`
				: `${who} unpinned ${what}`;
		}
		case 'plan.swap': {
			const n = num(p.plate);
			const w = num(p.withPlate);
			const mine = n !== null ? plateRef(n) : 'a plate';
			const theirs =
				(w !== null ? plateRef(w) : 'another plate') +
				(str(p.withBuild) ? ` of ${str(p.withBuild)}` : '');
			return `${who} swapped ${mine} (now on ${str(p.printer) ?? 'a printer'}) with ${theirs} (now on ${str(p.withPrinter) ?? 'a printer'})`;
		}
		case 'plan.time': {
			const n = num(p.plate);
			const label = n !== null ? plateRef(n) : 'a plate';
			const printer = str(p.printer) ?? 'a printer';
			const s = num(p.seconds);
			const g = num(p.grams);
			if ('seconds' in p && s === null && !('grams' in p && g !== null))
				return `${who} cleared the time of ${label} on ${printer}`;
			const bits = [
				s !== null ? `time on ${printer} to ${fmtHM(s)}` : '',
				g !== null ? `weight on ${printer} to ${fmt(g)} g` : ''
			].filter(Boolean);
			return `${who} set ${label}'s ${bits.join(' and its ') || `time on ${printer}`}`;
		}
		case 'plan.figures': {
			const printer = str(p.printer) ?? 'a printer';
			const file = str(p.fileName);
			const n = num(p.plates) ?? 0;
			const also = strList(p.also);
			return `${who} added times for ${printer}${also.length ? ` and ${also.join(', ')}` : ''}${file ? ` from ${file}` : ''} (${n} plate${n === 1 ? '' : 's'})`;
		}
		case 'plates.arrange': {
			const n = num(p.convertedRuns) ?? 0;
			return `${who} arranged the plates for ${str(p.printer) ?? 'the printer'} (${num(p.plates) ?? 0} plates)${n ? ` and converted ${n} print log${n === 1 ? '' : 's'} to part logs` : ''}`;
		}
		case 'plates.upload': {
			const n = num(p.convertedRuns) ?? 0;
			return `${who} organized the plates from ${str(p.fileName) ?? 'an uploaded 3MF'} (${num(p.plates) ?? 0} plates)${n ? ` and converted ${n} print log${n === 1 ? '' : 's'} to part logs` : ''}`;
		}
		case 'plates.template': {
			const pc = num(p.pieceParts) ?? 0;
			const pieces =
				pc > 0 ? ` and recorded the pieces of ${pc} part${pc === 1 ? '' : 's'} per plate` : '';
			return `${who} used ${str(p.fileName) ?? 'a sliced 3MF'} as the print template (${num(p.parts) ?? 0} parts learned, ${str(p.method) === 'exact' ? 'measured per object' : 'shared by volume'})${pieces}`;
		}
		case 'plates.template.forget':
			return `${who} removed the print template`;
		case 'printer.job.start': {
			const pr = str(p.printer) ?? 'the printer';
			const plate = num(p.plateNumber);
			return plate !== null
				? `${pr} started printing ${plateRef(plate)}${str(p.fileName) ? ` (${str(p.fileName)})` : ''}`
				: `${pr} started printing ${str(p.fileName) ?? 'a file'}`;
		}
		case 'printer.job.done': {
			const pr = str(p.printer) ?? 'The printer';
			const plate = num(p.plateNumber);
			const target = plate !== null ? plateRef(plate) : (str(p.fileName) ?? 'a print');
			const g = num(p.grams);
			if (p.result === 'unseen')
				return `${pr} was not monitored when ${target} ended; how it ended is not known`;
			return p.auto
				? `${pr} finished ${target}; the print was logged automatically${g !== null ? ` (${fmt(g)} g)` : ''}`
				: `${pr} finished ${target}`;
		}
		case 'printer.job.link': {
			const plate = num(p.plateNumber);
			return `${who} linked ${str(p.printer) ?? 'a printer'}'s print to ${plate !== null ? plateRef(plate) : 'a plate'}`;
		}
		case 'printer.job.unstarted': {
			const pr = str(p.printer) ?? 'The printer';
			const plate = num(p.plateNumber);
			const target = plate !== null ? plateRef(plate) : (str(p.fileName) ?? 'a print');
			return `${pr} ${p.result === 'failed' ? 'stopped' : 'cancelled'} ${target} before it started; nothing was logged`;
		}
		case 'printer.job.release': {
			const plate = num(p.plateNumber);
			return `${who} dismissed ${str(p.printer) ?? 'the printer'}'s stopped print${plate !== null ? ` of ${plateRef(plate)}` : ''}; its parts are no longer marked as printing`;
		}
		case 'filament.spools': {
			const s = num(p.spools);
			return s === null
				? `${who} updated spools for ${fil(p.role)}`
				: `${who} set ${fil(p.role)} starting spools to ${fmtSpools(s)} kg`;
		}
		case 'filament.on-hand': {
			const back = typeof p.backOn === 'string' ? backOnLabel(p.backOn) : null;
			return p.notOnHand === true
				? `${who} marked ${fil(p.role)} as not on hand${back ? ` (back ${back})` : ''}`
				: `${who} marked ${fil(p.role)} as on hand again`;
		}
		case 'filament.stock.add': {
			const kg = num(p.kg);
			const note = str(p.note);
			return `${who} added ${kg !== null ? `${fmtSpools(kg)} kg` : 'a spool'} of ${fil(p.role)}${note ? ` (${note})` : ''}`;
		}
		case 'filament.stock.remove': {
			const kg = num(p.kg);
			return `${who} removed an added spool of ${fil(p.role)}${kg !== null ? ` (${fmtSpools(kg)} kg)` : ''}`;
		}
		case 'filament.update': {
			const bits: string[] = [];
			if (str(p.name)) bits.push(`renamed it to "${str(p.name)}"`);
			if (str(p.material)) bits.push(`set the material to ${str(p.material)}`);
			if (str(p.hex)) bits.push('changed the color');
			if (num(p.spools) !== null) bits.push(`set spools to ${fmtSpools(num(p.spools) as number)}`);
			return `${who} updated ${fil(p.role)}${bits.length ? `: ${list(bits)}` : ''}`;
		}
		case 'design.update': {
			const bits: string[] = [];
			if (Array.isArray(p.moves)) {
				// "moved Wing Left and Wing Right to Overture Blue", one clause per target color.
				const byRole = new Map<string, { to: string; names: string[] }>();
				for (const m of p.moves as Obj[]) {
					const to = str(m.roleName) ?? fil(m.role);
					const key = str(m.role) ?? to;
					const e = byRole.get(key) ?? { to, names: [] };
					e.names.push(str(m.name) ?? part(m.slug));
					byRole.set(key, e);
				}
				for (const e of byRole.values()) bits.push(`moved ${list(e.names)} to ${e.to}`);
			}
			const names = (v: unknown): string[] =>
				Array.isArray(v) ? v.map((x) => str(x)).filter((x): x is string => !!x) : [];
			// "applied the Sunset palette; 5 parts back to their kit colors, 2 locked parts kept"
			const pal = obj(p.palette);
			if (pal) {
				const undo = pal.undo === true || str(pal.label) === 'previous';
				const nRemoved = Array.isArray(pal.removeRoles)
					? pal.removeRoles.length
					: Array.isArray(p.removeRoles)
						? p.removeRoles.length
						: Math.max(0, Math.round(num(pal.removed) ?? 0));
				const reset = Math.max(0, Math.round(num(pal.reset) ?? 0));
				const kept = Math.max(0, Math.round(num(pal.kept) ?? 0));
				const tail: string[] = [];
				if (reset)
					tail.push(
						`${reset} ${reset === 1 ? 'part back to its kit color' : 'parts back to their kit colors'}`
					);
				if (kept) tail.push(`${kept} locked ${kept === 1 ? 'part' : 'parts'} kept`);
				if (nRemoved)
					tail.push(
						`removed ${nRemoved} color ${nRemoved === 1 ? 'slot' : 'slots'} added for locked parts`
					);
				const head = undo
					? 'undid the palette change'
					: `applied the ${str(pal.label) ? `${str(pal.label)} ` : ''}palette`;
				bits.push(`${head}${tail.length ? `; ${tail.join(', ')}` : ''}`);
			}
			// Name + material, without repeating a material the name already carries ("Red PETG" + "PETG").
			const named = (name: string, material: string | null): string => {
				if (!material) return name;
				const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const edge = '(^|[^\\p{L}\\p{N}])';
				if (new RegExp(`${edge}${esc(material)}($|[^\\p{L}\\p{N}])`, 'iu').test(name)) return name;
				// "Black TPU" + "TPU 95A": the name already ends with the first words of the material.
				const words = material.split(/\s+/);
				for (let k = words.length - 1; k >= 1; k--) {
					const lead = words.slice(0, k).join(' ');
					if (new RegExp(`${edge}${esc(lead)}$`, 'iu').test(name))
						return `${name} ${words.slice(k).join(' ')}`;
				}
				return `${name} ${material}`;
			};
			const lockedAdded = Array.isArray(p.lockedAdded) ? (p.lockedAdded as unknown[]) : [];
			for (const raw of lockedAdded) {
				const e = obj(raw);
				if (!e) continue;
				const ps = names(e.parts);
				const slot = named(str(e.name) ?? 'a new color', str(e.material));
				bits.push(`kept ${ps.length ? list(ps) : 'locked parts'} on a new color slot (${slot})`);
			}
			const locked = names(p.locked);
			if (locked.length) bits.push(`locked the part color of ${list(locked)}`);
			const unlocked = names(p.unlocked);
			if (unlocked.length) bits.push(`unlocked the part color of ${list(unlocked)}`);
			const added = (p.added ?? null) as Obj | null;
			if (added) bits.push(`added a color: ${str(added.name) ?? 'new color'}`);
			const removed = obj(p.removed);
			if (removed) {
				const label = named(str(removed.name) ?? 'a color', str(removed.material));
				const rep = obj(p.replacedBy);
				if (!rep) bits.push(`removed a color: ${str(removed.name) ?? 'a color'}`);
				else {
					const n = num(removed.parts);
					const repLabel = named(str(rep.name) ?? 'another color', str(rep.material));
					let t = `removed ${label}; ${
						n === null ? 'its parts' : n === 1 ? 'its 1 part' : `its ${fmt(n)} parts`
					} now ${n === 1 ? 'uses' : 'use'} ${repLabel}`;
					const extra: string[] = [];
					const sp = num(removed.spools);
					if (sp !== null && sp > 0)
						extra.push(`dropped ${fmtSpools(sp)} ${sp === 1 ? 'spool' : 'spools'} of stock`);
					if (extra.length) t += ` and ${list(extra)}`;
					bits.push(t);
				}
			}
			return bits.length ? `${who} ${list(bits)}` : `${who} changed the colors`;
		}
		// `before` ({roles, partRoles, lockedParts}) is the undo snapshot; it is stored, never rendered.
		case 'design.apply':
			// Only a started build stores `before`; a plain apply on a not-started build reads without the suffix.
			return `${who} applied ${str(p.designName) ? `the color design "${str(p.designName)}"` : 'a color design'}${p.mode === 'full' && obj(p.before) ? ' (colors and part colors replaced)' : ''}`;
		// Colors only: slots and part colors change, plates and progress stay. `skipped` lists slots left
		// alone: [{ role, name?, reason: 'material' | 'locked' }].
		case 'design.recolor': {
			const skipped = (Array.isArray(p.skipped) ? p.skipped : [])
				.map((x) => obj(x))
				.filter((x): x is Obj => !!x)
				.map((x) => {
					const why =
						x.reason === 'material'
							? 'other material'
							: x.reason === 'locked'
								? 'locked parts'
								: null;
					return `${str(x.name) ?? fil(x.role)}${why ? ` (${why})` : ''}`;
				});
			const head = str(p.designName)
				? `${who} changed the colors to design "${str(p.designName)}"`
				: `${who} changed the colors to a design`;
			return `${head} (colors only; plates and progress kept)${skipped.length ? `; left ${list(skipped)} as they were` : ''}`;
		}
		// Historical kind: no code writes it any more, but old builds keep these rows and they must still read as a sentence.
		case 'build.import': {
			const bits = [
				num(p.parts) !== null ? `${fmt(num(p.parts) as number)} parts` : null,
				num(p.runs) !== null ? `${fmt(num(p.runs) as number)} prints` : null
			].filter((x): x is string => !!x);
			const what = `progress from the original prototype${bits.length ? ` (${list(bits)})` : ''}${p.replaced ? ', replacing what was there' : ''}`;
			return a.userId === null && !a.userName
				? `An administrator imported ${what}`
				: `${who} imported ${what}`;
		}
		case 'assembly.item': {
			const step = str(p.step) ?? 'a step';
			const text = str(p.text) ?? step;
			const kind = str(p.item) ?? 'step';
			const note = str(p.note);
			const parts: string[] = [];
			if (typeof p.done === 'boolean') {
				if (kind === 'step')
					parts.push(p.done ? `marked step "${step}" done` : `reopened step "${step}"`);
				else if (kind === 'check')
					parts.push(p.done ? `ticked "${text}" in "${step}"` : `unticked "${text}" in "${step}"`);
				else
					parts.push(
						p.done ? `checked off ${text} in "${step}"` : `unchecked ${text} in "${step}"`
					);
			}
			if (note)
				parts.push(
					note === 'cleared' ? `removed a note on "${step}"` : `added a note on "${step}"`
				);
			return `${who} ${parts.length ? list(parts) : `changed "${step}"`}`;
		}
		case 'handoff.update': {
			const fields = Array.isArray(p.fields) ? p.fields.filter((f) => typeof f === 'string') : [];
			return fields.length === 1 && fields[0] === 'safetyChecked'
				? `${who} updated the safety sign-off`
				: `${who} updated the handoff details`;
		}
		case 'build.handoff':
			return str(p.organization)
				? `${who} marked the chair as handed off to ${str(p.organization)}`
				: `${who} marked the chair as handed off`;
		case 'photo.add':
			return `${who} added a ${photoKind(p.photoKind)} photo`;
		case 'photo.delete':
			return `${who} removed a ${photoKind(p.photoKind)} photo`;
		default:
			return `${who} made a change (${a.kind})`;
	}
}

function photoKind(v: unknown): string {
	return v === 'finished' ? 'finished-chair' : v === 'handoff' ? 'handoff' : 'progress';
}

/**
 * The printer the given parts were last put on ("Where is it printing?"), read from the newest
 * `printing.start` activity that covers any of them; a later `printing.stop` or logged run on
 * them ends it. Null when unknown. The activity list holds the newest 50 rows.
 */
export function startedOnPrinter(
	view: Pick<BuildView, 'activity'>,
	slugs: readonly string[],
	plateNumber: number | null = null
): string | null {
	for (const a of view.activity) {
		const p = (a.payload ?? {}) as Obj;
		if (a.kind === 'run.add' || a.kind === 'run.undo') {
			const covered = [p.partSlug, ...(Array.isArray(p.partSlugs) ? p.partSlugs : [])];
			if (plateNumber !== null && num(p.plateNumber) === plateNumber) return null;
			if (covered.some((s) => typeof s === 'string' && slugs.includes(s))) return null;
			continue;
		}
		if (a.kind !== 'printing.start' && a.kind !== 'printing.stop') continue;
		const on = Array.isArray(p.slugs)
			? p.slugs.filter((s): s is string => typeof s === 'string')
			: [];
		if (!on.some((s) => slugs.includes(s))) continue;
		return a.kind === 'printing.start' ? str(p.printer) : null;
	}
	return null;
}
