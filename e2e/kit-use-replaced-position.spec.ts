import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { closeTip, openTip, signInAsAdmin } from './helpers';
import { insertable, withE2eDb } from './db';

// Kit admin placement editor: "Use the position of ..." for a part of a non-default option. The imported
// model in kit-import.spec.ts is a few boxes with no replacing part that has geometry, so this spec gives
// the kit a synthetic model (boxes named by part slug, no MakeGood data) the way chair-stand-ins.spec.ts
// does, with known boxes and positions: the expected translation is exact. A `template_models` row plus
// placements are written, the GLB is served through `context.route`, and the template-level rows are
// restored in afterAll. Nothing is ever saved through the editor.
//
// Model (all boxes 80 mm cubes centred on their placement translation):
//   cushion-top  (-200, 100, 0)   cushion-base (0, -50, 100)    -> union centre (-100, 25, 50)
//   bucket-seat  (500, 0, 0), replaces both cushions and HAS geometry here
//   headrest-mount (0, 300, 0): in the default option, replaces nothing
//   push-handle-one-piece: a replacing part (one-piece handle) left out of the model: no geometry

const TABLES = ['template_models', 'template_part_placements'] as const;
const PLACED: Record<string, [number, number, number]> = {
	'cushion-top': [-200, 100, 0],
	'cushion-base': [0, -50, 100],
	'bucket-seat': [500, 0, 0],
	'headrest-mount': [0, 300, 0]
};
const SLUGS = Object.keys(PLACED);
const EXPECTED = [-100, 25, 50];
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

/** Gives the kit a synthetic 3D model (once per run). */
async function seedModel(id: string) {
	if (templateId) return;
	templateId = id;
	await withE2eDb(async (sql) => {
		for (const t of TABLES)
			snapshot[t] = [...(await sql`select * from ${sql(t)} where template_id = ${id}`)];
		for (const t of TABLES) await sql`delete from ${sql(t)} where template_id = ${id}`;
		await sql`insert into template_models (template_id, glb_path, version, size, slugs, source_note)
			values (${id}, 'e2e-synthetic.glb', 'e2e-use-replaced', ${GLB.length}, ${sql.json(SLUGS)}, 'e2e')`;
		for (const [slug, [x, y, z]] of Object.entries(PLACED)) {
			const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
			await sql`insert into template_part_placements (template_id, slug, matrix, instances, placed)
				values (${id}, ${slug}, ${sql.json(m)}, ${sql.json([])}, true)`;
		}
	});
}

test.afterAll(async () => {
	if (!templateId) return;
	await withE2eDb(async (sql) => {
		for (const t of TABLES) {
			await sql`delete from ${sql(t)} where template_id = ${templateId}`;
			for (const row of snapshot[t] ?? [])
				await sql`insert into ${sql(t)} ${sql(insertable(sql, row as Record<string, unknown>))}`;
		}
	});
});

const USE = 'Use the position of Cushion Top, Cushion Base';

/** Admin on the kit page with the synthetic model, the placement editor open and the model loaded. */
async function openEditor(page: Page) {
	await page
		.context()
		.route('**/api/templates/*/model.glb*', (route) =>
			route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: GLB })
		);
	await signInAsAdmin(page);
	await page.waitForLoadState('networkidle');
	const href = (await page.locator('a[href^="/admin/templates/"]').first().getAttribute('href'))!;
	await seedModel(decodeURIComponent(href.split('/').pop()!));
	await page.goto(href);
	await page.waitForLoadState('networkidle');
	const adv = page.getByTestId('advanced-placement');
	await adv.locator('summary h2').click();
	await expect(adv).toHaveJSProperty('open', true);
	await expect(adv.getByRole('group', { name: 'Filter parts' })).toBeVisible({ timeout: 30_000 });
	await expect
		.poll(() =>
			page.evaluate(() => {
				const s = (document.querySelector('.chair-viewer') as unknown as { __scene?: Scene })
					?.__scene;
				return !!s && s.loaded === true && s.instances.size > 0;
			})
		)
		.toBe(true);
	return adv;
}

interface Scene {
	loaded: boolean;
	instances: Map<string, unknown[]>;
}

/** A part's row in the editor's list: the button whose name span is exactly the part name. */
const row = (adv: Locator, name: string) =>
	adv.locator('button.pe-part').filter({
		has: adv
			.page()
			.locator('.pe-part-name', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}$`) })
	});

async function select(adv: Locator, name: string) {
	await row(adv, name).click();
	await expect(row(adv, name)).toHaveAttribute('aria-pressed', 'true');
	await expect(adv.getByRole('heading', { level: 3, name })).toBeVisible();
}

async function nums(adv: Locator, group: 'pos' | 'rot') {
	return Promise.all(
		['x', 'y', 'z'].map(async (a) => Number(await adv.getByTestId(`pe-${group}-${a}`).inputValue()))
	);
}

async function expectNums(adv: Locator, group: 'pos' | 'rot', want: number[]) {
	await expect
		.poll(
			async () => {
				const got = await nums(adv, group);
				return got.every((n, i) => Math.abs(n - want[i]) <= 0.01);
			},
			{ message: `${group} fields equal ${want.join(', ')}` }
		)
		.toBe(true);
}

/** World centre of a part's box, read through the scene (boxes are centred on their translation). */
const centreOf = (page: Page, part: string) =>
	page.evaluate((slug) => {
		type V3 = { applyMatrix4(m: unknown): V3; x: number; y: number; z: number };
		type Geo = { boundingBox: { getCenter(v: V3): V3 } | null; computeBoundingBox(): void };
		const s = (document.querySelector('.chair-viewer') as unknown as { __scene: unknown })
			.__scene as {
			camera: { position: { clone(): V3 & { set(...n: number[]): V3 } } };
			instances: Map<string, { meshes: { geometry: Geo; matrixWorld: unknown }[] }[]>;
		};
		const mesh = s.instances.get(slug)![0].meshes[0];
		if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
		const c = s.camera.position.clone().set(0, 0, 0);
		mesh.geometry.boundingBox!.getCenter(c);
		c.applyMatrix4(mesh.matrixWorld);
		return [c.x, c.y, c.z];
	}, part);

const TIP = 'About using the position of the replaced parts';

test.describe('use the position of the replaced parts, desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('the button moves the copy onto the replaced parts and only the position changes', async ({
		page
	}) => {
		const adv = await openEditor(page);
		await select(adv, 'Foaming TPU Bucket Seat');
		const btn = adv.getByTestId('pe-use-replaced');
		await expect(btn).toBeVisible();
		await expect(btn).toHaveText(USE);
		await expect(btn).toBeEnabled();
		// The explanation is behind the "i" next to the button.
		const about = await openTip(page, TIP);
		await expect(about).toContainText('Only the position changes, not the rotation');
		await expect(about).toContainText('nothing is saved until you press Save');
		await closeTip(page, about);
		const save = adv.getByRole('button', { name: 'Save', exact: true });
		const revert = adv.getByRole('button', { name: 'Revert', exact: true });
		const seatRow = row(adv, 'Foaming TPU Bucket Seat');
		await expectNums(adv, 'pos', [500, 0, 0]);
		await expect(save).toBeDisabled();
		await expect(seatRow).not.toContainText('unsaved');

		await btn.click();
		await expectNums(adv, 'pos', EXPECTED);
		await expectNums(adv, 'rot', [0, 0, 0]);
		await expect(seatRow).toContainText('placed (unsaved)');
		await expect(save).toBeEnabled();
		await expect
			.poll(async () => (await centreOf(page, 'bucket-seat')).map(Math.round))
			.toEqual(EXPECTED);

		// Again: nothing changes.
		await btn.click();
		await expectNums(adv, 'pos', EXPECTED);
		await expectNums(adv, 'rot', [0, 0, 0]);

		await revert.click(); // never save
		await expectNums(adv, 'pos', [500, 0, 0]);
		await expect(seatRow).not.toContainText('unsaved');
		await expect(save).toBeDisabled();
	});

	test('a rotated copy keeps its rotation and its box lands on the replaced parts', async ({
		page
	}) => {
		const adv = await openEditor(page);
		await select(adv, 'Foaming TPU Bucket Seat');
		const rz = adv.getByTestId('pe-rot-z');
		await rz.fill('30');
		await rz.press('Tab');
		await expectNums(adv, 'rot', [0, 0, 30]);
		await expect(row(adv, 'Foaming TPU Bucket Seat')).toContainText('unsaved');

		await adv.getByTestId('pe-use-replaced').click();
		await expectNums(adv, 'rot', [0, 0, 30]);
		await expectNums(adv, 'pos', EXPECTED);
		await expect
			.poll(async () => {
				const c = await centreOf(page, 'bucket-seat');
				return c.every((n, i) => Math.abs(n - EXPECTED[i]) <= 0.01);
			})
			.toBe(true);
		await adv.getByRole('button', { name: 'Revert', exact: true }).click(); // never save
		await expectNums(adv, 'rot', [0, 0, 0]);
	});

	test('with the replaced parts not placed the button is disabled and the tip says which', async ({
		page
	}) => {
		const adv = await openEditor(page);
		for (const name of ['Cushion Top', 'Cushion Base']) {
			await select(adv, name);
			await adv.getByLabel('Show on the 3D chair').uncheck();
			await expect(row(adv, name)).toContainText('not placed (unsaved)');
		}
		await select(adv, 'Foaming TPU Bucket Seat');
		const btn = adv.getByTestId('pe-use-replaced');
		await expect(btn).toBeVisible();
		await expect(btn).toBeDisabled();
		const note = await openTip(page, TIP);
		await expect(note).toContainText(
			'Cushion Top, Cushion Base are not placed yet, so there is nothing to match'
		);
		await closeTip(page, note);

		// Placing one of them again turns the button on.
		await select(adv, 'Cushion Base');
		await adv.getByLabel('Show on the 3D chair').check();
		await select(adv, 'Foaming TPU Bucket Seat');
		await expect(btn).toBeEnabled();
		const back = await openTip(page, TIP);
		await expect(back).toContainText('Only the position changes');
		await closeTip(page, back);
		// Revert both cushions: nothing saved.
		for (const name of ['Cushion Top', 'Cushion Base']) {
			await select(adv, name);
			const revert = adv.getByRole('button', { name: 'Revert', exact: true });
			if (await revert.isEnabled()) await revert.click();
		}
	});

	test('no button for a part that replaces nothing or has no geometry', async ({ page }) => {
		const adv = await openEditor(page);
		await select(adv, 'Headrest Mount');
		await expect(adv.getByTestId('pe-use-replaced')).toHaveCount(0);
		await expect(adv.getByRole('button', { name: TIP, exact: true })).toHaveCount(0);
		await select(adv, 'Cushion Top');
		await expect(adv.getByTestId('pe-use-replaced')).toHaveCount(0);
		// Replaces the other handle parts but is not in the model.
		await select(adv, 'Push Handle (one piece)');
		await expect(adv.getByText('has no geometry in the model')).toBeVisible();
		await expect(adv.getByTestId('pe-use-replaced')).toHaveCount(0);
	});

	test('nothing is persisted: after a reload without Save the placement is as before', async ({
		page
	}) => {
		const adv = await openEditor(page);
		await select(adv, 'Foaming TPU Bucket Seat');
		await adv.getByTestId('pe-use-replaced').click();
		await expectNums(adv, 'pos', EXPECTED);
		await page.reload();
		await page.waitForLoadState('networkidle');
		await adv.locator('summary h2').click();
		await expect(adv.getByRole('group', { name: 'Filter parts' })).toBeVisible({ timeout: 30_000 });
		await select(adv, 'Foaming TPU Bucket Seat');
		await expectNums(adv, 'pos', [500, 0, 0]);
		await expect(row(adv, 'Foaming TPU Bucket Seat')).not.toContainText('unsaved');
		await expect(adv.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
		// The stored row itself is untouched.
		const [r] = await withE2eDb(
			(sql) =>
				sql<{ matrix: number[] }[]>`select matrix from template_part_placements
					where template_id = ${templateId} and slug = 'bucket-seat'`
		);
		expect(r.matrix.slice(12, 15)).toEqual([500, 0, 0]);
	});
});

test.describe('use the position of the replaced parts, phone', () => {
	test.use({ hasTouch: true, isMobile: true });

	for (const [width, height] of [
		[390, 844],
		[360, 740]
	]) {
		test(`${width} px: the button, its tip and the open note fit and nothing overflows`, async ({
			page
		}) => {
			await page.setViewportSize({ width, height });
			const adv = await openEditor(page);
			await select(adv, 'Foaming TPU Bucket Seat');
			const btn = adv.getByTestId('pe-use-replaced');
			const tip = adv.getByRole('button', { name: TIP, exact: true });
			await btn.scrollIntoViewIfNeeded();
			await expect(btn).toBeVisible();
			await expect(tip).toBeVisible();
			await btn.click();
			await expectNums(adv, 'pos', EXPECTED);
			const note = await openTip(page, TIP);
			const m = await page.evaluate((label) => {
				const b = document
					.querySelector('[data-testid="pe-use-replaced"]')!
					.getBoundingClientRect();
				const t = document.querySelector(`[aria-label="${label}"]`)!.getBoundingClientRect();
				return {
					over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
					vw: window.innerWidth,
					bl: b.left,
					br: b.right,
					bh: b.height,
					tl: t.left,
					tr: t.right
				};
			}, TIP);
			expect(m.over, 'page scrolls sideways').toBeLessThanOrEqual(0);
			expect(m.bl).toBeGreaterThanOrEqual(0);
			expect(m.br).toBeLessThanOrEqual(m.vw);
			expect(m.tl).toBeGreaterThanOrEqual(0);
			expect(m.tr).toBeLessThanOrEqual(m.vw);
			expect(m.bh, 'button is a comfortable touch target').toBeGreaterThanOrEqual(32);
			const nb = (await note.boundingBox())!;
			expect(nb.x, 'open note inside the screen (left)').toBeGreaterThanOrEqual(0);
			expect(nb.x + nb.width, 'open note inside the screen (right)').toBeLessThanOrEqual(
				m.vw + 0.5
			);
			await closeTip(page, note);
			await adv.getByRole('button', { name: 'Revert', exact: true }).click(); // never save
		});
	}
});
