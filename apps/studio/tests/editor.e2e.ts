import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import type { Project } from '../../../packages/scene';

async function loaded(page: Page) {
  await expect(page.locator('.status-ready')).toHaveText('Ready');
}
async function seek(page: Page, frame: number, last = 359) {
  const ruler = page.getByRole('slider', { name: 'Playhead' });
  const box = (await ruler.boundingBox())!;
  await ruler.click({ position: { x: Math.max(1, Math.min(box.width - 1, box.width * frame / last)), y: 10 } });
  await expect(ruler).toHaveAttribute('aria-valuenow', String(frame));
}
async function download(page: Page, trigger: () => Promise<void>) {
  const pending = page.waitForEvent('download', { timeout: 30000 });
  await trigger();
  const result = await pending;
  const path = (await result.path())!;
  return { bytes: await readFile(path), path, name: result.suggestedFilename() };
}
async function exportStill(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('combobox', { name: 'Export format' }).selectOption('png');
  return download(page, () => page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click());
}
function alphaStats(png: PNG) {
  let clear = 0, opaque = 0, edge = 0, amber = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b, a] = [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
    if (a === 0) clear++;
    else if (a === 255) opaque++;
    else edge++;
    if (a > 125 && r > 180 && r > g * 1.18 && g > b * 1.2) amber++;
  }
  return { clear, opaque, edge, amber };
}

test('creates, animates, reopens and exports a 4K Arctic route', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/');
  await loaded(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Polar Fieldwork');
  await page.getByRole('button', { name: 'Create project' }).click();
  await loaded(page);
  await expect(page.getByRole('combobox', { name: 'Projection' })).toHaveValue('EPSG:3413');
  await expect(page.getByRole('combobox', { name: 'Resolution preset' })).toHaveValue('3840x2160');
  await page.getByRole('button', { name: 'Polar Fieldwork', exact: true }).click();
  const example = await download(page, () => page.getByRole('button', { name: 'Save Arctic Expedition copy…' }).click());
  const bundledExample = JSON.parse(await readFile(
    new URL('../../../assets/examples/Arctic Expedition.boreal', import.meta.url), 'utf8'
  )) as Project;
  expect(example.name).toBe('Arctic Expedition.boreal');
  expect(JSON.parse(example.bytes.toString())).toEqual({ ...bundledExample, id: expect.any(String) });
  await expect(page.getByRole('button', { name: 'Polar Fieldwork', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Draw expedition route' }).click();
  const map = page.getByRole('application', { name: 'Interactive map canvas' });
  const box = (await map.boundingBox())!;
  for (const [x, y] of [[.25, .42], [.37, .34], [.55, .38], [.68, .52]]) {
    await map.click({ position: { x: box.width * x, y: box.height * y } });
  }
  await page.getByRole('button', { name: 'Finish route' }).click();
  await page.getByRole('button', { name: 'Apply Draw On' }).click();
  await expect(page.getByRole('button', { name: 'Keyframe Expedition Route at frame 252' })).toBeVisible();
  await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
  await page.getByRole('button', { name: 'Animation', exact: true }).click();
  await page.getByRole('button', { name: 'Animate zoom in' }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const projectFile = await download(page, () => page.getByRole('button', { name: 'Save project', exact: true }).click());
  const project = JSON.parse(projectFile.bytes.toString()) as Project;
  expect(project.name).toBe('Polar Fieldwork');
  expect(project.shots[0].tracks).toHaveLength(2);
  expect(project.shots[0].tracks.find((track) => track.property === 'reveal')!.keys).toEqual([
    { frame: 12, value: 0 }, { frame: 252, value: 1 }
  ]);
  await seek(page, 100);
  await page.getByRole('button', { name: 'Safe area guides' }).click();
  await page.getByRole('button', { name: 'Transparency checkerboard' }).click();
  const before = await exportStill(page);
  const still = PNG.sync.read(before.bytes);
  expect([still.width, still.height]).toEqual([3840, 2160]);
  const stats = alphaStats(still);
  expect(stats.clear).toBeGreaterThan(50000);
  expect(stats.opaque).toBeGreaterThan(100);
  expect(stats.edge).toBeGreaterThan(1000);
  expect(stats.amber).toBeGreaterThan(100);
  expect([...still.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  const sample = still.data.findIndex((value, index) => index % 4 === 3 && value > 30 && value < 225);
  expect(sample).toBeGreaterThan(3);
  const alpha = still.data[sample] / 255;
  const source = still.data[sample - 3];
  const onDark = Math.round(source * alpha + 16 * (1 - alpha));
  const onLight = Math.round(source * alpha + 240 * (1 - alpha));
  expect(onDark).toBeLessThan(onLight);

  await page.locator('input[type=file][accept*=".boreal"]').setInputFiles({
    name: projectFile.name, mimeType: 'application/json', buffer: projectFile.bytes
  });
  await expect(page.getByRole('status')).toHaveText('Project opened');
  await loaded(page);
  await seek(page, 100);
  const reopened = await exportStill(page);
  expect(reopened.bytes.equals(before.bytes)).toBe(true);

  await page.getByRole('button', { name: 'Set work area start' }).click();
  await seek(page, 102);
  await page.getByRole('button', { name: 'Set work area end' }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('combobox', { name: 'Export format' }).selectOption('png-sequence');
  await page.getByRole('checkbox', { name: 'Work area only' }).check();
  const sequence = await download(page, () => page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click());
  const entries = unzipSync(sequence.bytes);
  expect(Object.keys(entries)).toEqual(['frame_000000.png', 'frame_000001.png', 'frame_000002.png', 'sequence.json']);
  expect(JSON.parse(new TextDecoder().decode(entries['sequence.json']))).toMatchObject({
    firstFrame: 100, frameCount: 3, width: 3840, height: 2160, frameRate: { numerator: 24, denominator: 1 }
  });
  expect(Buffer.from(entries['frame_000000.png']).equals(before.bytes)).toBe(true);
  expect(Buffer.from(entries['frame_000002.png']).equals(before.bytes)).toBe(false);
  expect(errors).toEqual([]);
});

test('bundled content reopens offline after the production app has been cached', async ({ page, context }) => {
  await page.goto('/');
  await loaded(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await loaded(page);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await loaded(page);
  await expect(page.getByRole('button', { name: 'Arctic Expedition' })).toBeVisible();
  await expect(page.getByText('Offline', { exact: true })).toBeVisible();
});

test('reports a missing dataset before exporting and accepts embedded GeoJSON', async ({ page }) => {
  await page.goto('/');
  await loaded(page);
  await page.locator('input[type=file][accept*=".geojson"]').setInputFiles({
    name: 'Science station.geojson',
    mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-145, 75] }, properties: { name: 'Station 1' } }]
    }))
  });
  await expect(page.getByRole('button', { name: 'Science station', exact: true })).toBeVisible();
  const result = await download(page, () => page.getByRole('button', { name: 'Save project', exact: true }).click());
  const project = JSON.parse(result.bytes.toString()) as Project;
  const ref = project.shots[0].layers[0].source!;
  expect(project.assets[JSON.stringify([ref.id, ref.version])]).toMatchObject({
    type: 'FeatureCollection', features: [expect.anything()]
  });
  project.shots[0].layers[0].source = { id: 'missing/dataset', version: '1' };
  await page.locator('input[type=file][accept*=".boreal"]').setInputFiles({
    name: 'missing.boreal', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project))
  });
  await expect(page.locator('.status-ready')).toHaveText('Missing sources');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
});

test('loads a versioned remote dataset, verifies it and clears its cache', async ({ page }) => {
  const asset = JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-150, 70], [-148, 71]] }, properties: {} }]
  });
  const config = {
    schemaVersion: 1,
    entries: [{
      id: 'sample/route', name: 'Field survey', description: 'Test line', version: '2026', category: 'Research',
      kind: 'line', coverage: 'Arctic', scale: 'Local', crs: 'EPSG:4326',
      license: 'Public domain', attribution: 'Survey test', source: 'https://boreal-catalog.example/survey',
      asset: 'survey.geojson', bytes: Buffer.byteLength(asset), sha256: createHash('sha256').update(asset).digest('hex'),
      renderers: ['projected'], dependencies: []
    }]
  };
  await page.route('https://boreal-catalog.example/catalog.json', (route) => route.fulfill({
    json: config, headers: { 'access-control-allow-origin': '*' }
  }));
  await page.route('https://boreal-catalog.example/survey.geojson', (route) => route.fulfill({
    contentType: 'application/geo+json', body: asset, headers: { 'access-control-allow-origin': '*' }
  }));
  await page.goto('/');
  await loaded(page);
  await page.getByRole('button', { name: 'Sources', exact: true }).click();
  await page.getByLabel('Custom catalog URL').fill('https://boreal-catalog.example/catalog.json');
  await page.getByRole('button', { name: 'Load catalog' }).click();
  await page.getByRole('button', { name: 'Add Field survey' }).click();
  await expect(page.getByRole('button', { name: 'Field survey', exact: true })).toBeVisible();
  await loaded(page);
  await page.getByRole('button', { name: 'Sources', exact: true }).click();
  const row = page.locator('.source-item').filter({ hasText: 'Field survey' });
  await expect(row).toContainText('Available offline');
  await page.getByRole('button', { name: 'Clear remote cache' }).click();
  await expect(row).toContainText('Download');
});

test('anchors and dismisses layer menus and edits waypoints without resetting animation', async ({ page }) => {
  await page.goto('/');
  await loaded(page);
  const row = page.getByRole('button', { name: 'Expedition Route', exact: true }).first();
  const rowBox = (await row.boundingBox())!;
  await row.click({ button: 'right', position: { x: 45, y: 10 } });
  const menu = page.getByRole('group', { name: 'Layer actions' });
  await expect(menu).toBeVisible();
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.x).toBeCloseTo(rowBox.x + 45, 0);
  expect(menuBox.y).toBeCloseTo(rowBox.y + 10, 0);
  await page.getByRole('button', { name: 'Safe area guides' }).click();
  await expect(menu).toHaveCount(0);

  await row.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();

  await row.click({ button: 'right' });
  await menu.getByRole('button', { name: 'Edit waypoints' }).click();
  const waypoint = page.getByRole('button', { name: 'Waypoint 3', exact: true });
  await expect(waypoint).toBeVisible();
  const before = (await waypoint.boundingBox())!;
  await page.mouse.move(before.x + 6, before.y + 6);
  await page.mouse.down();
  await page.mouse.move(before.x + 27, before.y - 11, { steps: 5 });
  await page.mouse.up();
  const moved = (await waypoint.boundingBox())!;
  expect(moved.x).toBeGreaterThan(before.x + 15);

  await page.getByRole('button', { name: 'Insert after' }).click();
  const map = (await page.getByRole('application', { name: 'Interactive map canvas' }).boundingBox())!;
  await page.mouse.click(map.x + map.width * .55, map.y + map.height * .42);
  await expect(page.getByText('Waypoint 4 of 9')).toBeVisible();
  await page.getByRole('button', { name: 'Delete waypoint' }).click();
  await expect(page.getByText('Waypoint 4 of 8')).toBeVisible();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(waypoint).toHaveCount(0);

  const exported = await download(page, () => page.getByRole('button', { name: 'Save project', exact: true }).click());
  const edited = (JSON.parse(exported.bytes.toString()) as Project).shots[0];
  const original = (JSON.parse(await readFile(
    new URL('../../../assets/examples/Arctic Expedition.boreal', import.meta.url), 'utf8'
  )) as Project).shots[0];
  const route = (shot: Project['shots'][number]) => shot.layers.find((layer) => layer.kind === 'route')!;
  expect(route(edited).points).toHaveLength(8);
  expect(route(edited).points![2]).not.toEqual(route(original).points![2]);
  expect(route(edited).style).toEqual(route(original).style);
  expect(edited.tracks).toEqual(original.tracks);
});

test('native saves reuse the path after editing, dropping a project, and restoring it', async ({ page }) => {
  const source = JSON.parse(await readFile(
    new URL('../../../assets/examples/Arctic Expedition.boreal', import.meta.url), 'utf8'
  )) as Project;
  const firstPath = '/demo/First project.boreal';
  const droppedPath = '/demo/Dropped project.boreal';
  let pickers = 0;
  const writes: { path: string; project: Project }[] = [];

  await page.exposeFunction('borealTestNative', (command: string, args: {
    path?: string; bytes?: number[]; header?: string;
  }) => {
    if (command === 'encoder_status') return { available: false };
    if (command === 'plugin:dialog|save') { pickers++; return firstPath; }
    if (command === 'read_project') {
      expect(args.path).toBe(droppedPath);
      return JSON.stringify({ ...source, name: 'Dropped project' });
    }
    if (command === 'write_project') {
      writes.push({
        path: JSON.parse(args.header!),
        project: JSON.parse(new TextDecoder().decode(new Uint8Array(args.bytes!)))
      });
      return;
    }
    throw new Error('Unexpected native command ' + command);
  });

  await page.addInitScript(() => {
    const callbacks: ((event: { event: string; id: number; payload: unknown }) => void)[] = [];
    let dropListener: number | undefined;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWebview: { label: 'main' }, currentWindow: { label: 'main' } },
        transformCallback(callback: typeof callbacks[number]) { return callbacks.push(callback) - 1; },
        async invoke(command: string, args: { handler?: number; event?: string } | Uint8Array, options?: { headers?: Record<string, string> }) {
          if (command === 'plugin:event|listen' && !(args instanceof Uint8Array)) {
            if (args.event === 'tauri://drag-drop') dropListener = args.handler;
            return args.handler;
          }
          return Reflect.get(window, 'borealTestNative')(command, args instanceof Uint8Array
            ? { bytes: Array.from(args), header: options?.headers?.['project-path'] } : args);
        }
      }
    });
    window.addEventListener('boreal-test-drop', (event) => {
      if (dropListener === undefined) throw new Error('Native drop listener was not registered');
      callbacks[dropListener]({
        event: 'tauri://drag-drop', id: dropListener,
        payload: { paths: [(event as CustomEvent).detail], position: { x: 0, y: 0 } }
      });
    });
  });

  await page.goto('/');
  await loaded(page);
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  await page.getByRole('textbox', { name: 'Layer name' }).fill('Edited expedition route');
  await page.keyboard.press('Control+s');
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].path).toBe(firstPath);
  expect(writes[1].project.shots[0].layers[0].name).toBe('Edited expedition route');

  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('boreal-test-drop', { detail })), droppedPath);
  await expect(page.getByRole('button', { name: 'Dropped project', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expedition Route', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Layer name' }).fill('Recovered route edits');
  await page.getByRole('textbox', { name: 'Layer name' }).blur();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('boreal-recovery-v1') ?? '{}').path)).toBe(droppedPath);
  await page.reload();
  await page.getByRole('button', { name: 'Restore autosave' }).click();
  await expect(page.getByRole('button', { name: 'Recovered route edits', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2].path).toBe(droppedPath);
  expect(writes[2].project.shots[0].layers[0].name).toBe('Recovered route edits');
  expect(pickers).toBe(1);
});


test('scrubs and exports the bundled Arctic sea ice observations offline', async ({ page, context }) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/');
  await loaded(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await loaded(page);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);

  await page.getByRole('button', { name: 'Arctic Expedition', exact: true }).click();
  await page.getByRole('button', { name: 'Arctic Sea Ice 2024', exact: true }).click();
  await loaded(page);
  await expect(page.getByText('January 2024', { exact: true })).toBeVisible();
  const winter = PNG.sync.read((await exportStill(page)).bytes);
  await seek(page, 192, 287);
  await expect(page.getByText('September 2024', { exact: true })).toBeVisible();
  const summer = PNG.sync.read((await exportStill(page)).bytes);
  expect([summer.width, summer.height]).toEqual([3840, 2160]);
  const countIce = (image: PNG) => {
    let count = 0;
    for (let offset = 0; offset < image.data.length; offset += 4) {
      const red = image.data[offset], green = image.data[offset + 1], blue = image.data[offset + 2];
      if (red > 135 && red < 175 && green > 180 && blue > green) count++;
    }
    return count;
  };
  expect(countIce(winter)).toBeGreaterThan(countIce(summer) * 1.4);
  expect(countIce(summer)).toBeGreaterThan(100000);

  const withoutLabel = page.getByRole('checkbox', { name: 'Label in render' });
  await withoutLabel.uncheck();
  const clean = PNG.sync.read((await exportStill(page)).bytes);
  const caption = (image: PNG) => {
    const start = (1900 * image.width + 83) * 4;
    return image.data.subarray(start, start + 8 * 4);
  };
  expect(caption(summer).equals(caption(clean))).toBe(false);
  const mapBytes = Math.floor(summer.height * .85) * summer.width * 4;
  expect(summer.data.subarray(0, mapBytes).equals(clean.data.subarray(0, mapBytes))).toBe(true);
  expect(errors).toEqual([]);
});
