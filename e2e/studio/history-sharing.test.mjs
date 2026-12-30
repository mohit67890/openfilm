/** A film two people work on, in the window: Ana has it open in Studio, two timelines and edits of hers not saved; Bo works in another folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { openShared, sync } from '../../packages/openfilm/studio/server/history-sync.mjs';
import { openProject } from '../../packages/openfilm/studio/server/projects.mjs';
import { startStudio } from '../../packages/openfilm/studio/server/server.mjs';

/** Each clip a picture of its own name: `up`, the way from the film to the project's folder. */
const film = (up, ...clips) => filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: clips.map(([id, from, to]) => ({ id, src: `${up}assets/${id}.svg`, at: from, time: [0, to - from] })) }] });
const TAB = 'timelines/Second/film.html';

test('sharing, syncing with the window open, and the one both changed', { timeout: process.env.OPENFILM_BROWSER_TIMEOUT_MS ? 240_000 : 120_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'of-history-sharing-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS_INDEX', 'SYNC_FOLDERS'];
  const before = new Map(names.map((n) => [`OPENFILM_${n}`, process.env[`OPENFILM_${n}`]]));
  for (const n of names) process.env[`OPENFILM_${n}`] = join(scratch, n.toLowerCase());
  process.env.OPENFILM_SYNC_FOLDERS = '1';
  await writeFile(process.env.OPENFILM_SKILLS_INDEX, '{"version":1,"skills":[]}');
  await mkdir(process.env.OPENFILM_TRASH_DIR, { recursive: true });
  const root = join(process.env.OPENFILM_LIBRARY, 'Harbor'), bo = join(scratch, 'bo'), hub = join(scratch, 'hub.git');
  for (const dir of [join(root, 'timelines/Second'), join(root, 'assets'), join(bo, '.openfilm')]) await mkdir(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', hub]);
  const picture = (dir, id) => writeFile(join(dir, `assets/${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#486b8e"/><text x="140" y="110" font-size="64" fill="#fff">${id}</text></svg>`);
  for (const id of 'abc') await picture(root, id);
  await writeFile(join(root, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['c', 4, 6]));
  await writeFile(join(root, TAB), film('../../', ['a', 0, 2], ['b', 2, 4], ['c', 4, 6]));
  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => {
    if (process.env.SHOTS) for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(process.env.SHOTS, 'last.png') });
    await browser.close();
    await studio.close();
    for (const [n, v] of before) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const { timelines } = await (await fetch(`${studio.origin}/api/plugins/film/projects/${project.id}/timelines`, { headers: { 'x-studio-key': studio.key } })).json();
  const second = timelines.find((x) => x.folder === 'timelines/Second').id;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'reduce' });
  page.setDefaultTimeout(Number(process.env.OPENFILM_BROWSER_TIMEOUT_MS) || 8_000);
  await page.addInitScript(() => { localStorage.setItem('openfilm.language', 'en'); localStorage.setItem('openfilm.mode', 'studio'); });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const front = page.locator('[data-page-front]');
  const block = (id) => front.locator(`[data-block-id^="${id}#"]`).first();
  const show = async (id) => { await page.goto(`${studio.origin}/projects/${id}?key=${studio.key}`); await block('a').waitFor(); };
  const drop = async (id) => { await block(id).click(); await page.keyboard.press('Delete'); await block(id).waitFor({ state: 'detached' }); };
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }); };
  const has = async (dir, path, ids) => {
    const deadline = Date.now() + 5000;
    for (;;) {
      const found = [...(await readFile(join(dir, path), 'utf8')).matchAll(/assets\/(\w)\.svg/g)].map((m) => m[1]).sort().join('');
      if (found === ids) return;
      if (Date.now() > deadline) assert.equal(found, ids, path);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const window = page.getByRole('dialog', { name: 'Version history', exact: true });
  const open = async () => { await page.getByRole('button', { name: 'Version history', exact: true }).first().click(); await window.waitFor(); };
  const close = async () => { await window.getByRole('button', { name: 'Close', exact: true }).click(); await window.waitFor({ state: 'detached' }); };
  const press = (name, within = window) => within.getByRole('button', { name, exact: true }).click();
  const says = (text) => window.getByRole('status').getByText(text).waitFor();

  /* a first edit by hand in the second timeline, then shared */
  await show(second);
  await drop('c');
  await open();
  await press('Share this film…');
  const share = page.getByRole('dialog', { name: 'Share this film', exact: true });
  await share.getByRole('textbox').fill(hub);
  await shot('share');
  await press('Share', share);
  await says('Sent 1 version.');
  await shot('shared');
  await openShared(bo, { url: hub, name: 'Bo' });
  await has(bo, TAB, 'ab');

  /* Bo's work in both timelines arrives in the open one, and what Ana did there by hand before does not undo it */
  await close();
  for (const id of 'def') await picture(bo, id);
  await writeFile(join(bo, TAB), film('../../', ['a', 0, 2], ['b', 2, 4], ['d', 4, 7]));
  await writeFile(join(bo, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['c', 4, 6], ['e', 6, 8]));
  await sync(bo);
  await open();
  await window.getByText('1 to get', { exact: true }).waitFor();
  await press('Sync');
  await says('Got 1 version.');
  await window.getByText('Bo · 1 clip added', { exact: true }).first().waitFor();
  await close();
  await block('d').waitFor();
  assert.equal(await block('c').count(), 0);
  await drop('b');
  await has(root, TAB, 'ad');
  await has(root, 'film.html', 'abce');

  /* the film plays while Bo's work on the other timeline comes */
  await writeFile(join(bo, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['e', 4, 8]));
  await sync(bo);
  await page.keyboard.press('Home');
  await front.getByRole('button', { name: 'Play', exact: true }).first().click();
  const synced = await page.evaluate(async (id) => (await fetch(`/api/projects/${id}/history/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json(), project.id);
  assert.deepEqual([synced.got, synced.sent], [1, 1]);
  await has(root, 'film.html', 'abe');
  await block('d').waitFor();

  /* both change the main timeline: asked, nothing touched until answered; then theirs, then taken back */
  await front.getByRole('tab', { name: 'Timeline 01' }).click();
  await block('e').waitFor();
  await block('c').waitFor({ state: 'detached' });
  await drop('b');
  await has(root, 'film.html', 'ae');
  await writeFile(join(bo, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['f', 4, 9]));
  await sync(bo, {}).then((r) => assert.ok(!('conflicts' in r)));
  await open();
  await press('Sync');
  const choose = page.getByRole('dialog', { name: 'Which one do you want to keep?', exact: true });
  await choose.getByText('Timeline 01', { exact: true }).last().waitFor();
  await choose.getByText('You and Bo both changed this.').waitFor();
  assert.equal(await choose.getByRole('button', { name: 'Sync', exact: true }).isDisabled(), true);
  await has(root, 'film.html', 'ae');
  await choose.getByLabel('Keep Bo’s').check();
  await shot('choose');
  await press('Sync', choose);
  await says(/Got 1 version\./);
  await has(root, 'film.html', 'abf');
  await shot('synced');
  await press('Undo last sync');
  await says('The film is as it was before the sync.');
  await has(root, 'film.html', 'ae');
  await close();
  await block('e').waitFor();
  assert.equal(await block('f').count(), 0);
  assert.deepEqual(errors, []);
});
