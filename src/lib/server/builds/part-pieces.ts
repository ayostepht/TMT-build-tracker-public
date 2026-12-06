import { and, eq } from 'drizzle-orm';
import { validateViewPieces } from '#lib/domain/plate-pieces.ts';
import { isObj } from '#lib/domain/guards.ts';
import { MAX_PIECES } from '#lib/domain/actions.ts';
import { ApiError } from '../access';
import { first, type Db } from '../db';
import { buildPlates } from '../db/schema';
import { livePrintingSlugs, mutateBuild } from './actions';

/**
 * Set which pieces of one part are on which plate ("Pieces on this plate…"). Body:
 * `{ slug, assignment }` where `assignment` is `{ "<plate number>": [piece index, …], … }` for every
 * plate that holds the part, or `null` to clear it (the whole part on every plate again). The whole
 * assignment is validated at once (`validatePartPieces`): every piece on exactly one plate. Refused
 * while the part is Printing (a piece print on a printer). Existing logs are not rewritten.
 */
export async function setPartPieces(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) throw new ApiError(400, 'Invalid body');
	const bad = (m: string): never => {
		throw new ApiError(400, m);
	};
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const slug = body.slug;
		if (typeof slug !== 'string' || !Object.hasOwn(view.state, slug)) return bad('Unknown part');
		const part = view.parts.find((p) => p.slug === slug);
		if (!part || part.components.length < 2) return bad('That part has no separate pieces');
		if (view.state[slug].status === 'Printing' || (await livePrintingSlugs(tx, buildId)).has(slug))
			return bad(`${part.name} is printing now. Take it off the printer first.`);
		const holding = view.plates.filter((p) => p.parts.includes(slug));
		if (holding.length < 2) return bad(`${part.name} is on one plate only`);
		if (holding.some((p) => p.perPartRuns || (p.runs || 1) > 1))
			return bad('A plate that prints more than once cannot split a part by pieces');

		let next: Record<number, number[]> | null = null;
		if (body.assignment !== null) {
			if (!isObj(body.assignment)) return bad('assignment must be an object or null');
			next = {};
			for (const [k, v] of Object.entries(body.assignment)) {
				if (!/^\d+$/.test(k) || !holding.some((p) => p.number === Number(k)))
					return bad(`${part.name} is not on plate ${k}`);
				if (!Array.isArray(v) || v.length > MAX_PIECES) return bad('Pieces must be a list');
				if (v.some((i) => typeof i !== 'number' || !Number.isInteger(i)))
					return bad('Pieces must be whole numbers');
				next[Number(k)] = [...new Set(v as number[])].sort((a, b) => a - b);
			}
			const check = validateViewPieces(
				view,
				Object.fromEntries(Object.entries(next).map(([n, l]) => [n, { [slug]: l }]))
			);
			if (!check.ok) return bad(check.messages[0]);
		}

		for (const p of holding) {
			const row = await first(
				tx
					.select({ partPieces: buildPlates.partPieces })
					.from(buildPlates)
					.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, p.number)))
			);
			if (!row) continue;
			const pieces = { ...(row.partPieces ?? {}) };
			if (next) pieces[slug] = next[p.number];
			else delete pieces[slug];
			await tx
				.update(buildPlates)
				.set({ partPieces: pieces })
				.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, p.number)));
		}
		return {
			kind: 'plate.pieces',
			payload: {
				slug,
				counts: next ? Object.fromEntries(Object.entries(next).map(([n, l]) => [n, l.length])) : {}
			},
			patches: []
		};
	});
}
