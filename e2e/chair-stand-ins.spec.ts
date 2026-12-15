import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import { createBuild, createChapter, signUp, TUNED_LAYOUT, uniqueEmail } from './helpers';
import { insertable, withE2eDb } from './db';

// Stand-in parts in the 3D chair (display only). A variant option whose part has no 3D model (the
// foaming bucket seat, instead of the two cushions) draws the replaced parts' shapes in place, in the
// replacing part's colour, and a tap on them selects the replacing part. The e2e server has no MakeGood
// kit, so this spec gives the build's template a synthetic model (boxes named by part slug, no MakeGood
// data) the way share-picture.spec.ts does: a `template_models` row plus placements, the GLB served from
// the browser side through `context.route`. The bucket seat is deliberately NOT in the model. The
// template-level rows are restored in afterAll; every case uses a build of its own.

const TABLES = ['template_models', 'template_part_placements'] as const;
// Cushions (replaced by the bucket seat), the headrest parts (a group with a "none" option) and one part
// no option touches. Not in the model: bucket-seat.
// The push handle parts (replaced by a custom one-piece handle in the custom-piece cases) and the grip
// the custom piece does not replace come last, so the other cases' layout is unchanged.
const PUSH = ['push-top', 'push-bottom', 'push-brace', 'push-pin'];
const SLUGS = [
	'cushion-top',
	'cushion-base',
	'headrest-mount',
	'soft-headrest',
	'seat-center',
	...PUSH,
	'push-grip'
];
const snapshot: Record<string, unknown[]> = {};
let templateId = '';

/** A GLB with one box mesh per node, each node named by part slug. */
function boxGlb(names: string[]): Buffer {
	const v = [
		[-1, -1, -1],
		[1, -1, -1],
		[1, 1, -1],
		[-1, 1, -1],
		[-1, -1, 1],
		[1, -1, 1],
		[1, 1, 1],
		[-1, 1, 1]
	].map((p) => p.map((x) => x * 40));
	const idx = [
		0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0,
		4, 3, 4, 7
	];
	const pos = Buffer.alloc(v.length * 12);
	v.forEach((p, i) => p.forEach((x, k) => pos.writeFloatLE(x, i * 12 + k * 4)));
	const ind = Buffer.alloc(idx.length * 2);
	idx.forEach((x, i) => ind.writeUInt16LE(x, i * 2));
	const bin = Buffer.concat([pos, ind]);
	const json = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: names.map((_, i) => i) }],
		nodes: names.map((name) => ({ name, mesh: 0 })),
		meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
		buffers: [{ byteLength: bin.length }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: pos.length, target: 34962 },
			{ buffer: 0, byteOffset: pos.length, byteLength: ind.length, target: 34963 }
		],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: v.length,
				type: 'VEC3',
				min: [-40, -40, -40],
				max: [40, 40, 40]
			},
			{ bufferView: 1, componentType: 5123, count: idx.length, type: 'SCALAR' }
		]
	};
	let j = Buffer.from(JSON.stringify(json));
	j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
	const b = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
	const head = Buffer.alloc(12);
	head.write('glTF', 0, 'latin1');
	head.writeUInt32LE(2, 4);
	head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
	const ch = (len: number, type: string) => {
		const h = Buffer.alloc(8);
		h.writeUInt32LE(len, 0);
		h.write(type, 4, 'latin1');
		return h;
	};
	return Buffer.concat([head, ch(j.length, 'JSON'), j, ch(b.length, 'BIN\0'), b]);
}
const GLB = boxGlb(SLUGS);
// The same model with a box for the bucket seat as well (appended, so the layout of the others is
// unchanged): the replacing part has a 3D model of its own.
const SLUGS_SEAT = [...SLUGS, 'bucket-seat'];
const GLB_SEAT = boxGlb(SLUGS_SEAT);
/** The model currently seeded (its part count), so a repeat call for the same model does nothing. */
let seeded = 0;

/**
 * Gives the build's template a synthetic 3D model; boxes sit 160 mm apart along x. The template's own
 * rows are snapshotted once per run; a later call swaps the model (the spec's cases run one at a time),
 * and the default is the model without a bucket seat. The model version carries the part count, so the
 * two models never share a version (the URL carries it).
 */
async function seedModel(buildId: string, slugs: string[] = SLUGS, glb: Buffer = GLB) {
	await withE2eDb(async (sql) => {
		const [{ id }] = await sql<
			{ id: string }[]
		>`select template_id as id from builds where id = ${buildId}`;
		if (!templateId) {
			templateId = id;
			for (const t of TABLES)
				snapshot[t] = [...(await sql`select * from ${sql(t)} where template_id = ${id}`)];
		}
		if (seeded === slugs.length) return;
		for (const t of TABLES) await sql`delete from ${sql(t)} where template_id = ${id}`;
		await sql`insert into template_models (template_id, glb_path, version, size, slugs, source_note)
			values (${id}, 'e2e-synthetic.glb', ${`e2e-standin-${slugs.length}`}, ${glb.length}, ${sql.json(slugs)}, 'e2e')`;
		seeded = slugs.length;
		for (const [i, slug] of slugs.entries()) {
			const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i - 2) * 160, 0, 0, 1];
			await sql`insert into template_part_placements (template_id, slug, matrix, instances, placed)
				values (${id}, ${slug}, ${sql.json(m)}, ${sql.json([])}, true)`;
		}
	});
}

test.afterAll(async () => {
	if (!templateId) return;
	seeded = 0;
	await withE2eDb(async (sql) => {
		for (const t of TABLES) {
			await sql`delete from ${sql(t)} where template_id = ${templateId}`;
			for (const row of snapshot[t] ?? [])
				await sql`insert into ${sql(t)} ${sql(insertable(sql, row as Record<string, unknown>))}`;
		}
	});
});

/* The viewer hands its scene object to the host element (a debug / test handle, see ChairViewer.svelte);
 * only what these checks read is typed. */
interface Mesh {
	visible: boolean;
	userData: { slug?: string };
	material: { color: { getHexString(): string } };
}
interface Scene {
	loaded: boolean;
	standIns: Map<string, string>;
	instances: Map<string, { meshes: Mesh[] }[]>;
}
type Host = { __scene?: Scene };

/** True once the scene exists and the synthetic model's parts are in it. */
const sceneLoaded = (page: Page) =>
	page.evaluate(() => {
		const s = (document.querySelector('.chair-viewer') as unknown as Host | null)?.__scene;
		return !!s && s.loaded === true && s.instances.size > 0;
	});

/** The scene's replaced slug -> replacing slug map, as sorted pairs. */
const standIns = (page: Page) =>
	page.evaluate(() => {
		const s = (document.querySelector('.chair-viewer') as unknown as Host).__scene!;
		return [...s.standIns].sort((a, b) => a[0].localeCompare(b[0]));
	});

/** The first mesh of a part's first instance: the slug it answers to, visibility, sRGB colour. */
const meshOf = (page: Page, part: string) =>
	page.evaluate((slug) => {
		const s = (document.querySelector('.chair-viewer') as unknown as Host).__scene!;
		const m = s.instances.get(slug)?.[0]?.meshes[0];
		return m
			? {
					slug: m.userData.slug ?? null,
					visible: m.visible,
					color: m.material.color.getHexString()
				}
			: null;
	}, part);

/** A fresh owner and build, with the synthetic model, opened on the Design tab with the model loaded. */
async function openDesign(page: Page, label: string, withSeatModel = false) {
	const glb = withSeatModel ? GLB_SEAT : GLB;
	await page
		.context()
		.route('**/api/templates/*/model.glb*', (route) =>
			route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb })
		);
	await signUp(page, 'Olive Owner', uniqueEmail(label));
	await createChapter(page, `Standin ${label} ${Date.now().toString(36)}`);
	const buildId = await createBuild(page, 'Stand-in chair');
	if (withSeatModel) await seedModel(buildId, SLUGS_SEAT, GLB_SEAT);
	else await seedModel(buildId);
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('canvas').first()).toBeVisible();
	await expect
		.poll(() => sceneLoaded(page), { message: 'the synthetic model has loaded into the scene' })
		.toBe(true);
	return buildId;
}

async function chooseSeat(page: Page, option: RegExp) {
	await page.getByRole('tab', { name: 'Options', exact: true }).click();
	await page.getByTestId('design-options').getByRole('radio', { name: option }).check();
}

/** The part's row on the Parts tab (opens that tab first). */
async function partRow(page: Page, slug: string) {
	await page.getByRole('tab', { name: 'Parts', exact: true }).click();
	return page.locator(`[data-testid="part-row"][data-slug="${slug}"]`);
}

/** sRGB hex (6 lowercase digits) of the slot swatch on a part row. */
async function swatchHex(page: Page, slug: string) {
	const row = await partRow(page, slug);
	return row.locator('.mini').evaluate((el) => {
		const m = getComputedStyle(el)
			.backgroundColor.match(/\d+(\.\d+)?/g)!
			.map(Number);
		return m
			.slice(0, 3)
			.map((n) => Math.round(n).toString(16).padStart(2, '0'))
			.join('');
	});
}

/**
 * A real pointer tap on the middle of a rendered mesh: the mesh's box centre is projected to the screen
 * with the scene's own camera (three.js maths on the scene's objects) and the mouse clicks there.
 *
 * The projection is only trusted once the view has settled: no camera animation running (selecting a part
 * eases the camera to it), the camera's aspect and the drawing buffer match the canvas's box (the scene
 * follows a layout change, such as the part sheet closing, one observer callback later) and the point is
 * the same on two frames in a row. Projected earlier, the point lands on whatever the camera shows at the
 * click, which on a slow runner can be another part.
 *
 * The scene's own picker must also return the target's drawn part at the point.
 *
 * One late change cannot be seen from outside: a design change gives the viewer a new model object, which
 * loads the model again (the server's answer to a change arrives after the optimistic one) and, once it
 * is installed, snaps the camera back to the whole-chair view without any animation. A point projected
 * from the zoomed view just before that lands on another part (a tap meant for the cushion opened the
 * push handle). So the camera at the moment of the pointer-up is compared with the one the point was
 * projected from, and the tap is made again when they differ.
 */
async function tapMesh(page: Page, part: string) {
	const project = () =>
		page.evaluate((slug) => {
			type V3 = {
				applyMatrix4(m: unknown): V3;
				project(c: unknown): { x: number; y: number };
			};
			type Geo = { boundingBox: { getCenter(v: V3): V3 } | null; computeBoundingBox(): void };
			const s = (document.querySelector('.chair-viewer') as unknown as Host).__scene as unknown as {
				canvas: HTMLCanvasElement;
				anim: unknown;
				THREE: { Vector2: new (x: number, y: number) => unknown };
				raycaster: {
					setFromCamera(p: unknown, c: unknown): void;
					intersectObjects(o: unknown[], r: boolean): { object: { userData: { slug?: string } } }[];
				};
				pickables: unknown[];
				camera: {
					aspect: number;
					position: { clone(): V3 & { set(...n: number[]): V3 }; toArray(): number[] };
				};
				instances: Map<
					string,
					{ meshes: { geometry: Geo; matrixWorld: unknown; userData: { slug?: string } }[] }[]
				>;
			};
			const r = s.canvas.getBoundingClientRect();
			// Drawing buffer in CSS px (setSize(w, h, false) scales it by the device pixel ratio).
			const buffered =
				Math.abs(s.canvas.width / devicePixelRatio - r.width) <= 1 &&
				Math.abs(s.canvas.height / devicePixelRatio - r.height) <= 1;
			const mesh = s.instances.get(slug)![0].meshes[0];
			if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
			const centre = s.camera.position.clone().set(0, 0, 0);
			mesh.geometry.boundingBox!.getCenter(centre);
			centre.applyMatrix4(mesh.matrixWorld);
			const n = centre.project(s.camera);
			const x = r.left + ((n.x + 1) / 2) * r.width;
			const y = r.top + ((1 - n.y) / 2) * r.height;
			// The scene's own picker at that point: the nearest pickable part's drawn slug.
			s.raycaster.setFromCamera(new s.THREE.Vector2(n.x, n.y), s.camera);
			const picked = s.raycaster.intersectObjects(s.pickables, false)[0]?.object.userData.slug;
			const settled =
				s.anim === null &&
				buffered &&
				Math.abs(s.camera.aspect - r.width / r.height) < 0.01 &&
				picked === mesh.userData.slug;
			return { settled, x, y, camera: s.camera.position.toArray().join() };
		}, part);
	for (let attempt = 1; ; attempt++) {
		let last: { x: number; y: number; camera: string } | null = null;
		await expect
			.poll(
				async () => {
					const p = await project();
					const same = !!last && Math.hypot(p.x - last.x, p.y - last.y) < 0.5;
					last = p;
					return p.settled && same;
				},
				{ message: `the 3D view settled before tapping ${part}` }
			)
			.toBe(true);
		// The camera at the moment the pointer goes up (before the scene's own handler reads it).
		await page.evaluate(() => {
			window.addEventListener(
				'pointerup',
				() => {
					const s = (
						document.querySelector('.chair-viewer') as unknown as {
							__scene: { camera: { position: { toArray(): number[] } } };
						}
					).__scene;
					(window as unknown as { __upCamera: string }).__upCamera = s.camera.position
						.toArray()
						.join();
				},
				{ capture: true, once: true }
			);
		});
		await page.mouse.click(last!.x, last!.y);
		const up = await page.evaluate(() => (window as unknown as { __upCamera: string }).__upCamera);
		if (up === last!.camera) return;
		expect(attempt, `the camera kept moving under the tap on ${part}`).toBeLessThan(4);
	}
}

type Cam = { p: number[]; t: number[] };
/** Waits until the camera pose has not changed for several animation frames, then returns it. */
const settledPose = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<Cam>((resolve, reject) => {
				const s = (document.querySelector('.chair-viewer') as unknown as Host)
					.__scene as unknown as {
					camera: { position: { toArray(): number[] } };
					controls: { target: { toArray(): number[] } };
				};
				const read = () => [...s.camera.position.toArray(), ...s.controls.target.toArray()];
				const started = performance.now();
				let last = read();
				let still = 0;
				const step = () => {
					const now = read();
					still = now.every((v, i) => Math.abs(v - last[i]) < 1e-4) ? still + 1 : 0;
					last = now;
					if (still >= 20) resolve({ p: now.slice(0, 3), t: now.slice(3) });
					else if (performance.now() - started > 8000)
						reject(new Error('the camera never settled'));
					else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			})
	);

/** Zooms with the mouse wheel over the canvas centre and returns the settled pose. */
async function userZoom(page: Page): Promise<Cam> {
	const box = (await page.locator('canvas').first().boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	const before = await settledPose(page);
	await page.mouse.wheel(0, -600);
	await expect
		.poll(async () => JSON.stringify((await settledPose(page)).p) !== JSON.stringify(before.p), {
			message: 'the wheel moved the camera'
		})
		.toBe(true);
	return settledPose(page);
}

/** A few animation frames plus a short pause, for queued effects after a server answer. */
const afterFrames = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				let n = 0;
				const step = () => (++n >= 10 ? setTimeout(resolve, 400) : requestAnimationFrame(step));
				requestAnimationFrame(step);
			})
	);

function expectSamePose(after: Cam, before: Cam) {
	const r = (a: number[]) => a.map((v) => Math.round(v * 100) / 100);
	expect(r(after.p), 'camera position').toEqual(r(before.p));
	expect(r(after.t), 'orbit target').toEqual(r(before.t));
}

const CUSHIONS = [
	['cushion-base', 'bucket-seat'],
	['cushion-top', 'bucket-seat']
];

/**
 * The bucket seat has a 3D model of its own (the model includes a box for it) and its option is chosen.
 * While it prints it is drawn as itself and nothing stands in; set to Not printing, the replaced cushion
 * shapes are drawn for it in its colour, a tap on them selects it, and its own box stays hidden; bringing
 * it back restores the first state.
 */
async function checkSeatWithModel(page: Page) {
	await chooseSeat(page, /Foaming TPU bucket seat/);
	await expect
		.poll(async () => (await meshOf(page, 'bucket-seat'))?.visible, {
			message: 'the bucket seat is drawn as itself'
		})
		.toBe(true);
	expect(await standIns(page)).toEqual([]);
	expect(await meshOf(page, 'bucket-seat')).toMatchObject({ slug: 'bucket-seat', visible: true });
	for (const s of ['cushion-top', 'cushion-base'])
		expect(await meshOf(page, s), `${s} is hidden while the seat prints`).toMatchObject({
			slug: s,
			visible: false
		});
	const ownColor = (await meshOf(page, 'bucket-seat'))!.color;

	// Not printing: the cushion shapes stand in, the seat's own box is hidden.
	await (await partRow(page, 'bucket-seat')).click();
	const sheet = page.getByTestId('part-sheet');
	await sheet.getByTestId('part-not-printing').click();
	await expect(sheet.getByTestId('part-bring-back')).toBeVisible();
	await expect.poll(() => standIns(page)).toEqual(CUSHIONS);
	const hex = await swatchHex(page, 'bucket-seat');
	expect(hex).toBe(ownColor);
	for (const s of ['cushion-top', 'cushion-base'])
		expect(await meshOf(page, s), `${s} is drawn for the bucket seat`).toMatchObject({
			slug: 'bucket-seat',
			visible: true,
			color: hex
		});
	expect(await meshOf(page, 'bucket-seat')).toMatchObject({ visible: false });
	await expect(sheet.getByTestId('part-borrowed')).toHaveText(
		'Preview uses the shape of Cushion Top, Cushion Base'
	);

	// A real tap on a replaced shape selects the bucket seat.
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	// Opening the row flew the camera to the part and that view is kept: frame the whole chair again.
	await page.getByRole('button', { name: 'Reset view' }).click();
	await tapMesh(page, 'cushion-base');
	await expect(sheet).toBeVisible();
	await expect(sheet).toContainText('Foaming TPU Bucket Seat');
	await expect(sheet.getByTestId('part-borrowed')).toHaveText(
		'Preview uses the shape of Cushion Top, Cushion Base'
	);

	// Bring back: the seat is drawn as itself again and the stand-ins go.
	await sheet.getByTestId('part-bring-back').click();
	await expect.poll(() => standIns(page)).toEqual([]);
	await expect.poll(async () => (await meshOf(page, 'bucket-seat'))?.visible).toBe(true);
	for (const s of ['cushion-top', 'cushion-base'])
		expect(await meshOf(page, s)).toMatchObject({ slug: s, visible: false });
}

test.describe('stand-in parts, desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('default cushions: no stand-in and no borrowed-shape line', async ({ page }) => {
		await openDesign(page, 'si-default');
		expect(await standIns(page)).toEqual([]);
		for (const s of ['cushion-top', 'cushion-base'])
			expect(await meshOf(page, s)).toMatchObject({ slug: s, visible: true });
		// Selecting a cushion shows its sheet, with no "Preview uses ..." line.
		await tapMesh(page, 'cushion-top');
		await expect(page.getByTestId('part-sheet')).toBeVisible();
		await expect(page.getByTestId('part-borrowed')).toHaveCount(0);
	});

	test('bucket seat: both cushion shapes stand in, take its colour and a tap selects it', async ({
		page
	}) => {
		await openDesign(page, 'si-bucket');
		await chooseSeat(page, /Foaming TPU bucket seat/);

		await expect
			.poll(() => standIns(page))
			.toEqual([
				['cushion-base', 'bucket-seat'],
				['cushion-top', 'bucket-seat']
			]);
		for (const s of ['cushion-top', 'cushion-base'])
			expect(await meshOf(page, s), `${s} is drawn for the bucket seat`).toMatchObject({
				slug: 'bucket-seat',
				visible: true
			});
		// A part no option touches keeps its own slug.
		expect(await meshOf(page, 'seat-center')).toMatchObject({ slug: 'seat-center' });

		// Colour: the bucket seat's slot colour, as the swatch on its part row shows it.
		const hex = await swatchHex(page, 'bucket-seat');
		for (const s of ['cushion-top', 'cushion-base'])
			await expect.poll(async () => (await meshOf(page, s))?.color).toBe(hex);

		// Moving the bucket seat to another slot recolours the stand-ins (and nothing else).
		await (await partRow(page, 'bucket-seat')).click();
		const sheet = page.getByTestId('part-sheet');
		await expect(sheet).toBeVisible();
		const other = sheet
			.getByRole('group', { name: 'Move to a slot' })
			.locator('button:not(.cur):enabled');
		await expect(other.first()).toBeVisible();
		const centre = (await meshOf(page, 'seat-center'))!.color;
		await other.first().click();
		await expect.poll(async () => (await meshOf(page, 'cushion-top'))?.color).not.toBe(hex);
		expect((await meshOf(page, 'cushion-base'))!.color).toBe(
			(await meshOf(page, 'cushion-top'))!.color
		);
		expect((await meshOf(page, 'seat-center'))!.color).toBe(centre);
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();

		// A real tap on a cushion shape selects the bucket seat; its sheet names the borrowed shapes.
		await tapMesh(page, 'cushion-base');
		await expect(sheet).toBeVisible();
		await expect(sheet).toContainText('Foaming TPU Bucket Seat');
		await expect(sheet.getByTestId('part-borrowed')).toHaveText(
			'Preview uses the shape of Cushion Top, Cushion Base'
		);
		// The "no 3D preview" note and tag are not shown for a part that has a stand-in.
		await expect(sheet).not.toContainText('No 3D preview for this part');
		await expect((await partRow(page, 'bucket-seat')).getByText('no 3D preview')).toHaveCount(0);

		// Back to cushions: the stand-ins go.
		await chooseSeat(page, /^Cushions/);
		await expect.poll(() => standIns(page)).toEqual([]);
		expect(await meshOf(page, 'cushion-top')).toMatchObject({ slug: 'cushion-top' });
	});

	test('an option with no parts leaves the gap', async ({ page }) => {
		await openDesign(page, 'si-none');
		expect(await meshOf(page, 'headrest-mount')).toMatchObject({ visible: true });
		await page.getByRole('tab', { name: 'Options', exact: true }).click();
		await page
			.getByTestId('design-options')
			.getByRole('radio', { name: /No headrest/ })
			.check();
		await expect.poll(async () => (await meshOf(page, 'headrest-mount'))?.visible).toBe(false);
		expect((await meshOf(page, 'soft-headrest'))?.visible).toBe(false);
		expect(await standIns(page)).toEqual([]);
		expect(await meshOf(page, 'cushion-top')).toMatchObject({
			slug: 'cushion-top',
			visible: true
		});
	});

	test('bucket seat set to not printing: the replaced shapes stay drawn', async ({ page }) => {
		await openDesign(page, 'si-skip');
		await chooseSeat(page, /Foaming TPU bucket seat/);
		await expect.poll(async () => (await standIns(page)).length).toBe(2);
		const pairs = [
			['cushion-base', 'bucket-seat'],
			['cushion-top', 'bucket-seat']
		];
		const before = {
			top: (await meshOf(page, 'cushion-top'))!.color,
			base: (await meshOf(page, 'cushion-base'))!.color
		};

		await (await partRow(page, 'bucket-seat')).click();
		await page.getByTestId('part-sheet').getByTestId('part-not-printing').click();
		const sheet = page.getByTestId('part-sheet');
		// The replacing part has no model of its own, so the shapes it replaced stay in the chair.
		await expect(sheet.getByTestId('part-bring-back')).toBeVisible();
		expect(await standIns(page)).toEqual(pairs);
		for (const s of ['cushion-top', 'cushion-base'])
			expect(await meshOf(page, s), `${s} stays drawn`).toMatchObject({
				slug: 'bucket-seat',
				visible: true,
				color: s === 'cushion-top' ? before.top : before.base
			});
		await expect(page.getByTestId('part-borrowed')).toHaveText(
			'Preview uses the shape of Cushion Top, Cushion Base'
		);

		// A tap on a stand-in shape selects the replacing part while it is not printing.
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		await tapMesh(page, 'cushion-base');
		await expect(sheet).toBeVisible();
		await expect(sheet).toContainText('Foaming TPU Bucket Seat');
		await expect(sheet.getByTestId('part-bring-back')).toBeVisible();

		// Contrast: a part with its own model that is not printing is hidden.
		await page.keyboard.press('Escape');
		await (await partRow(page, 'seat-center')).click();
		await sheet.getByTestId('part-not-printing').click();
		await expect.poll(async () => (await meshOf(page, 'seat-center'))?.visible).toBe(false);

		// Bringing the bucket seat back keeps the stand-ins.
		await page.keyboard.press('Escape');
		await (await partRow(page, 'bucket-seat')).click();
		await sheet.getByTestId('part-bring-back').click();
		await expect.poll(async () => (await standIns(page)).length).toBe(2);
		expect(await meshOf(page, 'cushion-top')).toMatchObject({
			slug: 'bucket-seat',
			visible: true
		});
	});

	test('bucket seat with a model of its own: drawn as itself while printing, stands in when not printing', async ({
		page
	}) => {
		await openDesign(page, 'si-model', true);
		await checkSeatWithModel(page);
	});
});

test.describe('stand-in parts, phone', () => {
	test.use({ hasTouch: true, isMobile: true });

	for (const [width, height] of [
		[390, 844],
		[360, 740]
	]) {
		test(`${width} px: the borrowed-shape line is visible and nothing overflows`, async ({
			page
		}) => {
			await page.setViewportSize({ width, height });
			await openDesign(page, `si-ph${width}`);
			await chooseSeat(page, /Foaming TPU bucket seat/);
			await expect.poll(async () => (await standIns(page)).length).toBe(2);
			await (await partRow(page, 'bucket-seat')).click();
			const line = page.getByTestId('part-borrowed');
			await line.scrollIntoViewIfNeeded();
			await expect(line).toBeVisible();
			await expect(line).toHaveText('Preview uses the shape of Cushion Top, Cushion Base');
			const m = await page.evaluate(() => {
				const r = document.querySelector('[data-testid="part-borrowed"]')!.getBoundingClientRect();
				const sheet = document.querySelector('[data-testid="part-sheet"]') as HTMLElement;
				return {
					page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
					sheet: sheet.scrollWidth - sheet.clientWidth,
					left: r.left,
					right: r.right,
					vw: window.innerWidth
				};
			});
			expect(m.page, 'page scrolls sideways').toBeLessThanOrEqual(0);
			expect(m.sheet, 'part sheet content wider than the sheet').toBeLessThanOrEqual(0);
			expect(m.left).toBeGreaterThanOrEqual(0);
			expect(m.right).toBeLessThanOrEqual(m.vw);
		});
	}
});

/* ---- custom pieces: a custom part has no 3D model, so the kit parts it replaces (marked Not printing)
 * keep their shapes in the chair, in the custom part's colour. Before the fix those shapes vanished
 * (standIns empty, meshes hidden). */

interface CustomView {
	skipped: { slug: string }[];
	filaments: { key: string; hex: string }[];
	parts: { slug: string; name: string; role: string; custom?: unknown }[];
	customPieces: { id: string; name: string; parts: string[]; replaces: string[] }[];
}
const viewOf = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as CustomView;

/** sRGB hex of the custom part's filament, from the build view. */
async function customHex(page: Page, id: string) {
	const v = await viewOf(page, id);
	const role = v.parts.find((p) => p.custom)!.role;
	return v.filaments
		.find((f) => f.key === role)!
		.hex.replace('#', '')
		.toLowerCase();
}

/** Files tab: add a custom piece called `name` that replaces the kit parts `replaces` (slugs). */
async function addCustomPiece(page: Page, id: string, name: string, replaces: string[]) {
	await page.goto(`/builds/${id}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('add-custom-part').click();
	const dlg = page.getByTestId('custom-dialog');
	await expect(dlg).toBeVisible();
	await dlg.getByTestId('custom-3mf-file').setInputFiles({
		name: 'beta handle.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(
			makeProjectThreeMf({ plates: [{ name: 'BETA HANDLE', objects: [{ name: 'Beta handle' }] }] })
		)
	});
	await expect(dlg.getByTestId('custom-name')).toBeVisible();
	await dlg.getByTestId('custom-name').fill(name);
	const selects = dlg.locator(
		'select[aria-label^="Build color for"], select[aria-label="Color of the part"]'
	);
	for (let i = 0; i < (await selects.count()); i++)
		if (!(await selects.nth(i).inputValue())) await selects.nth(i).selectOption({ index: 2 });
	if (replaces.length) {
		// Open the "Replaces kit parts" list once, then tick every part: it stays open between ticks.
		await dlg.getByTestId('custom-replaces').locator('summary').click();
		for (const slug of replaces)
			await dlg.locator(`[data-testid="custom-replace-part"][data-slug="${slug}"]`).check();
	}
	await dlg.getByTestId('custom-add').click();
	await expect(dlg).toBeHidden();
	await expect(page.getByRole('status').filter({ hasText: `Added "${name}"` })).toBeVisible();
}

async function backToDesign(page: Page, id: string) {
	await page.goto(`/builds/${id}/design`);
	await page.waitForLoadState('networkidle');
	await expect.poll(() => sceneLoaded(page)).toBe(true);
}

test.describe('stand-in parts for a custom piece, desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('a custom piece replacing the push handle: its shapes stay in the chair, in its colour', async ({
		page
	}) => {
		const id = await openDesign(page, 'si-custom');
		const before = Object.fromEntries(
			await Promise.all(PUSH.map(async (s) => [s, (await meshOf(page, s))!.color] as const))
		);
		const grip = (await meshOf(page, 'push-grip'))!;
		await addCustomPiece(page, id, 'Beta one piece handle', PUSH);
		const piece = (await viewOf(page, id)).customPieces[0];
		expect(piece.replaces.sort()).toEqual([...PUSH].sort());
		const slug = piece.parts[0];
		await backToDesign(page, id);

		// Each replaced part stands in for the custom part: drawn, in the custom part's colour.
		await expect
			.poll(() => standIns(page))
			.toEqual(PUSH.map((s) => [s, slug]).sort((a, b) => a[0].localeCompare(b[0])));
		const hex = await customHex(page, id);
		for (const s of PUSH) {
			expect(await meshOf(page, s), `${s} is drawn for the custom part`).toMatchObject({
				slug,
				visible: true,
				color: hex
			});
			expect(hex, `${s} no longer has its old colour`).not.toBe(before[s]);
		}
		// The grip is not replaced: it keeps its own slug and colour.
		expect(await meshOf(page, 'push-grip')).toEqual(grip);

		// A tap on a borrowed shape opens a reduced sheet for the custom part.
		await tapMesh(page, 'push-pin');
		const sheet = page.getByTestId('part-sheet');
		await expect(sheet).toBeVisible();
		await expect(sheet).toContainText('Beta one piece handle');
		await expect(sheet.getByTestId('part-borrowed')).toContainText('Preview uses the shape of');
		await expect(sheet.getByTestId('part-borrowed')).toContainText('Push Handle Pin');
		await expect(sheet.getByTestId('part-custom')).toBeVisible();
		await expect(sheet.getByRole('group', { name: 'Move to a slot' })).toHaveCount(0);
		await sheet.getByRole('button', { name: 'Show custom parts' }).click();
		await expect(page.getByTestId('design-custom-parts')).toBeVisible();
	});

	test('bringing a replaced part back draws it as itself; removing the piece restores the rest', async ({
		page
	}) => {
		const id = await openDesign(page, 'si-custom-back');
		await addCustomPiece(page, id, 'Beta one piece handle', PUSH);
		await backToDesign(page, id);
		await expect.poll(async () => (await standIns(page)).length).toBe(4);

		// Un-skip one replaced part: it is drawn as itself and leaves the stand-in map.
		await expect((await partRow(page, 'push-pin')).getByTestId('part-row-skipped')).toBeVisible();
		await (await partRow(page, 'push-pin')).click();
		await page.getByTestId('part-sheet').getByTestId('part-bring-back').click();
		await page.keyboard.press('Escape');
		await expect
			.poll(async () => (await standIns(page)).map((e) => e[0]))
			.toEqual(['push-bottom', 'push-brace', 'push-top']);
		expect(await meshOf(page, 'push-pin')).toMatchObject({ slug: 'push-pin', visible: true });
		expect(await meshOf(page, 'push-top')).toMatchObject({ visible: true });
		expect((await meshOf(page, 'push-top'))!.slug).not.toBe('push-top');

		// Removing the custom piece, restoring the parts: nothing stands in, all drawn as themselves.
		await page.goto(`/builds/${id}/files`);
		await page.waitForLoadState('networkidle');
		await page.getByTestId('custom-remove').click();
		const dlg = page.getByTestId('custom-remove-dialog');
		await expect(dlg.getByTestId('custom-restore')).toBeChecked();
		await dlg.getByTestId('custom-remove-confirm').click();
		await expect(dlg).toBeHidden();
		await backToDesign(page, id);
		await expect.poll(() => standIns(page)).toEqual([]);
		for (const s of PUSH)
			expect(await meshOf(page, s), `${s} is drawn as itself`).toMatchObject({
				slug: s,
				visible: true
			});
	});

	test('a custom piece that replaces nothing leaves the chair as it was', async ({ page }) => {
		const id = await openDesign(page, 'si-custom-none');
		const before = await Promise.all(SLUGS.map((s) => meshOf(page, s)));
		await addCustomPiece(page, id, 'Cup holder', []);
		await backToDesign(page, id);
		expect(await standIns(page)).toEqual([]);
		expect(await Promise.all(SLUGS.map((s) => meshOf(page, s)))).toEqual(before);
		// The custom part itself is listed on the Parts tab; nothing new is drawn for it.
		await page.getByRole('tab', { name: 'Parts', exact: true }).click();
		await expect(page.getByTestId('design-custom-parts')).toContainText('Cup holder');
	});

	test('Studio draft: a custom piece replacing the push handle keeps its shapes in the chair', async ({
		page
	}) => {
		await page
			.context()
			.route('**/api/templates/*/model.glb*', (route) =>
				route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: GLB })
			);
		await signUp(page, 'Dana Draft', uniqueEmail('si-draft'));
		await page.goto('/studio');
		await page.waitForLoadState('networkidle');
		await page.getByTestId('new-draft').click();
		await page.getByTestId('create-draft').click();
		await expect(page).toHaveURL(/\/builds\/[^/]+\/design/);
		const id = new URL(page.url()).pathname.split('/')[2];
		await seedModel(id);
		await page.goto(`/builds/${id}/files`);
		await page.waitForLoadState('networkidle');
		await page.getByTestId('plate-layout').selectOption({ label: TUNED_LAYOUT });
		await expect(page.getByTestId('layout-name')).toContainText("MakeGood's");
		await addCustomPiece(page, id, 'Beta one piece handle', PUSH);
		const slug = (await viewOf(page, id)).customPieces[0].parts[0];
		await backToDesign(page, id);
		await expect.poll(async () => (await standIns(page)).length).toBe(4);
		const hex = await customHex(page, id);
		for (const s of PUSH)
			expect(await meshOf(page, s), `${s} is drawn for the custom part`).toMatchObject({
				slug,
				visible: true,
				color: hex
			});
		await tapMesh(page, 'push-top');
		await expect(page.getByTestId('part-sheet')).toContainText('Beta one piece handle');
		await expect(page.getByTestId('part-sheet').getByTestId('part-custom')).toBeVisible();
	});

	test('Studio draft: a bucket seat with a model of its own stands in when not printing', async ({
		page
	}) => {
		await page
			.context()
			.route('**/api/templates/*/model.glb*', (route) =>
				route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: GLB_SEAT })
			);
		await signUp(page, 'Dana Draft', uniqueEmail('si-draft-seat'));
		await page.goto('/studio');
		await page.waitForLoadState('networkidle');
		await page.getByTestId('new-draft').click();
		await page.getByTestId('create-draft').click();
		await expect(page).toHaveURL(/\/builds\/[^/]+\/design/);
		const id = new URL(page.url()).pathname.split('/')[2];
		await seedModel(id, SLUGS_SEAT, GLB_SEAT);
		await backToDesign(page, id);
		await checkSeatWithModel(page);
	});
});

test.describe('the camera stays where the maker put it', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('a chosen option and the server answer keep a zoomed view', async ({ page }) => {
		await openDesign(page, 'si-cam-option');
		const before = await userZoom(page);
		const saved = page.waitForResponse(
			(r) => r.request().method() !== 'GET' && r.url().includes('/api/') && r.ok()
		);
		await chooseSeat(page, /Foaming TPU bucket seat/);
		await saved;
		await expect.poll(() => standIns(page)).not.toEqual([]);
		await afterFrames(page);
		expectSamePose(await settledPose(page), before);
	});

	test('moving a part to another slot keeps a zoomed view', async ({ page }) => {
		await openDesign(page, 'si-cam-slot');
		await (await partRow(page, 'seat-center')).click();
		const sheet = page.getByTestId('part-sheet');
		await expect(sheet).toBeVisible();
		await settledPose(page);
		const before = await userZoom(page);
		const other = sheet
			.getByRole('group', { name: 'Move to a slot' })
			.locator('button:not(.cur):enabled');
		await expect(other.first()).toBeVisible();
		const centre = (await meshOf(page, 'seat-center'))!.color;
		const saved = page.waitForResponse(
			(r) => r.request().method() !== 'GET' && r.url().includes('/api/') && r.ok()
		);
		await other.first().click();
		await saved;
		await expect.poll(async () => (await meshOf(page, 'seat-center'))?.color).not.toBe(centre);
		await afterFrames(page);
		expectSamePose(await settledPose(page), before);
	});
});
