import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@openfilm/film';
import { openProject } from 'openfilm/kernel/server/projects';
import { startStudio } from 'openfilm/server';

const PAGE = '<!doctype html><body style="margin:0;background:#246"><script>window.film = { duration: 2, frame() {} };</script></body>';

/** A project of three timelines (its own film, `Clip one`, `Two`), a page of two seconds in each, open in a browser. */
async function opened(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'of-timeline-tabs-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS'];
  const saved = new Map(names.map((name) => [`OPENFILM_${name}`, process.env[`OPENFILM_${name}`]]));
  for (const name of names) process.env[`OPENFILM_${name}`] = join(scratch, name.toLowerCase());
  const root = join(process.env.OPENFILM_LIBRARY, 'Tabs');
  const folders = ['', 'timelines/Clip one', 'timelines/Two'];
  for (const folder of folders) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'page.html'), PAGE);
    writeFileSync(join(root, folder, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: [{ id: `own-${folders.indexOf(folder)}`, src: 'page.html', time: [0, 2] }] }] }));
  }
  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.OPENFILM_TEST_EDITOR_DIR });
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => {
    await browser.close();
    await studio.close();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'reduce' });
  await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
  const front = page.locator('[data-page-front]');
  await front.locator('[data-timeline-tab="timelines/Two"]').waitFor({ timeout: 45_000 });
  await front.locator('[data-block-id]').first().waitFor({ timeout: 45_000 });
  return { page, front, films: () => folders.map((folder) => readFileSync(join(root, folder, 'film.html'), 'utf8')) };
}

test('a tab dragged to the first place, or the project\'s own away from it, moves the tab and writes no film', { timeout: 90_000 }, async (t) => {
  const { page, front, films } = await opened(t);
  const before = films();
  const order = () => front.locator('[data-timeline-tab]').evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-timeline-tab')));
  const drag = async (from, to, x) => {
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/timelines$/.test(new URL(r.url()).pathname));
    await front.locator(`[data-timeline-tab="${from}"]`).dragTo(front.locator(`[data-timeline-tab="${to}"]`), { targetPosition: { x, y: 12 } });
    assert.ok((await saved).ok());
  };
  assert.deepEqual(await order(), ['', 'timelines/Clip one', 'timelines/Two']);
  await drag('timelines/Two', '', 3);
  assert.deepEqual(await order(), ['timelines/Two', '', 'timelines/Clip one']);
  await drag('', 'timelines/Clip one', 60);
  assert.deepEqual(await order(), ['timelines/Two', 'timelines/Clip one', '']);
  await page.reload();
  await front.locator('[data-block-id]').first().waitFor({ timeout: 45_000 });
  assert.deepEqual(await order(), ['timelines/Two', 'timelines/Clip one', ''], 'kept');
  assert.equal(await front.locator('[data-timeline-tab=""]').getAttribute('data-on'), 'true', 'the film shown is still shown');
  assert.deepEqual(films(), before);
});
