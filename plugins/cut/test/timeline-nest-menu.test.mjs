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
  return { page, front, root, films: () => folders.map((folder) => readFileSync(join(root, folder, 'film.html'), 'utf8')) };
}

test('the + menu puts another timeline in the one shown, after what is there, but none that holds it or is empty', { timeout: 90_000 }, async (t) => {
  const { page, front, root, films } = await opened(t);
  const before = films();
  const offered = async () => {
    await front.locator('[data-timeline-new] button').click();
    const item = page.getByRole('menuitem', { name: /^Add a timeline to/ });
    if (!(await item.count())) { await page.keyboard.press('Escape'); return []; }
    await item.hover();
    await page.getByRole('menuitem', { name: 'Two', exact: true }).waitFor();
    return page.getByRole('menuitem', { name: /^(Timeline 01|Clip one|Two)$/ }).allTextContents();
  };
  assert.deepEqual(await offered(), ['Clip one', 'Two'], 'the others, not the one shown');
  await page.getByRole('menuitem', { name: 'Clip one', exact: true }).click();
  await front.locator('[data-block-id]').nth(1).waitFor();
  await assert.doesNotReject(async () => { for (let n = 0; films()[0] === before[0]; n++) { if (n > 100) throw new Error('not saved'); await page.waitForTimeout(100); } });
  assert.match(films()[0], /<iframe [^>]*src="timelines\/Clip one\/film\.html[^>]*at="2"/, 'a clip that plays that timeline, at the end');
  assert.deepEqual(films().slice(1), before.slice(1));
  await page.getByText(/Clip one.*added|added.*Clip one/i).first().waitFor();

  writeFileSync(join(root, 'timelines/Two/film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [] }));
  const kept = films()[0];
  await offered();
  await page.getByRole('menuitem', { name: 'Two', exact: true }).click();
  await page.getByText('“Two” has nothing in it yet.').waitFor();
  assert.equal(films()[0], kept);

  await front.locator('[data-timeline-tab="timelines/Clip one"]').click();
  await page.locator('[data-page-front] [data-timeline-tab="timelines/Clip one"][data-on]').waitFor();
  assert.deepEqual(await offered(), ['Two'], 'not the film that holds this one');
});
