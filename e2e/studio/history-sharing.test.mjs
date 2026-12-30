/** A film two people work on, in the window: Ana has it open in Studio, two timelines and edits of hers not saved; Bo works in another folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { renameTimeline } from '../../plugins/film/server/timelines.mjs';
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
  const root = join(process.env.OPENFILM_LIBRARY, 'Harbor'), bo = join(scratch, 'bo'), hub = join(scratch, 'hub.git'), disk = join(scratch, 'disk');
  for (const dir of [disk, join(root, 'timelines/Second'), join(root, 'assets'), join(bo, '.openfilm')]) await mkdir(dir, { recursive: true });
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
  const open = async () => { await page.getByRole('button', { name: /^Version history/ }).first().click(); await window.waitFor(); };
  const close = async () => { await window.getByRole('button', { name: 'Close', exact: true }).click(); await window.waitFor({ state: 'detached' }); };
  const press = (name, within = window) => within.getByRole('button', { name, exact: true }).click();
  const says = (text) => window.getByRole('status').getByText(text).waitFor();
  /** What the player in `within` plays, by its pictures: a version's own timeline. */
  const plays = async (within, ids) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const frame = await within.locator('iframe').first().elementHandle({ timeout: 15_000 }).then((f) => f.contentFrame());
      const found = await frame.evaluate(() => [...document.querySelectorAll('[src*="assets/"]')].map((e) => /(\w)\.svg/.exec(e.getAttribute('src'))[1]).sort().join('')).catch(() => '');
      if (found === ids) return;
      if (Date.now() > deadline) assert.equal(found, ids);
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const side = (group, whose) => group.locator(`[data-side="${whose}"]`);

  /* a first edit by hand in the second timeline, then shared */
  await show(second);
  await drop('c');
  await open();
  await window.getByText('Only “Second”. The whole film is saved from “Timeline 01”.').waitFor();
  await shot('one-timeline');
  /* no git on this computer: said before anything is shared, with the way to it (the system's own window is stood in for) */
  let gitHere = false, installs = 0;
  await page.route('**/api/github/git', (route) => { installs++; gitHere = true; return answer(route, { url: '' }); });
  /* not signed in to GitHub: that first, in the window, then on with sharing (GitHub's part is stood in for) */
  let signedIn = false;
  const answer = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/history/sharing?suggest=*', (route) => (!gitHere ? answer(route, { error: 'x', code: 'git' }, 500) : signedIn ? route.fallback() : answer(route, { error: 'x', code: 'signed-out' }, 401)));
  await page.route('**/api/github/sign-in', (route) => answer(route, route.request().method() === 'POST' ? { code: 'AB12-CD34', url: 'https://github.com/login/device' } : { state: signedIn ? 'done' : 'waiting' }));
  await press('Share this film…');
  const git = page.getByRole('dialog', { name: 'One free tool is missing', exact: true });
  await press('Install', git);
  await shot('git');
  await press('Try again', git);
  assert.equal(installs, 1);
  const signIn = page.getByRole('dialog', { name: 'Sign in to GitHub', exact: true });
  await press('Sign in to GitHub', signIn);
  await signIn.getByText('AB12-CD34', { exact: true }).waitFor();
  signedIn = true;
  const share = page.getByRole('dialog', { name: 'Share this film', exact: true });
  await share.getByText(/About \d[\d.]* \wB is copied now;/).waitFor();
  await share.getByRole('textbox').fill(hub);
  /* not before a folder for the footage is chosen (the system's own dialog is stood in for) */
  assert.ok(await share.getByRole('button', { name: 'Share', exact: true }).isDisabled());
  await page.route('**/api/pick-folder', (route) => answer(route, { path: disk }));
  await press('Choose a folder…', share);
  await share.getByText(disk, { exact: true }).waitFor();
  await share.getByText(/Versions you saved in a single timeline are kept/).waitFor();
  await shot('share');
  /* refused: why is said there, where it can be read, and what was typed is still in the field */
  await share.getByRole('textbox', { name: 'Address on GitHub' }).fill('not an address');
  await press('Share', share);
  await share.getByRole('alert').getByText(/Paste the address of a GitHub repository/).waitFor();
  await shot('share-refused');
  await share.getByRole('textbox', { name: 'Address on GitHub' }).fill(hub);
  /* closed while it is being shared: it is not, and nothing went */
  let on = () => {};
  const held = new Promise((done) => { on = done; });
  await page.route('**/history/sharing', async (route) => { if (route.request().postDataJSON()?.url) await held; await route.fallback(); });
  await press('Share', share);
  await shot('sharing');
  await page.keyboard.press('Escape');
  await share.waitFor({ state: 'detached' });
  on();
  await says('Not shared. Nothing was sent.');
  assert.equal(execFileSync('git', ['ls-remote', hub], { encoding: 'utf8' }), '');
  await press('Share this film…');
  await share.getByRole('textbox').fill(hub);
  await press('Choose a folder…', share);
  await press('Share', share);
  await says('The film is shared.');
  await window.getByText('The whole film, all 2 timelines').waitFor();
  await shot('shared');
  await press('Invite someone');
  const people = page.getByRole('dialog', { name: 'People on this film', exact: true });
  await people.getByText(hub, { exact: true }).waitFor();
  await people.getByRole('button', { name: 'Close', exact: true }).last().click();
  /* the disk not there and new footage to send: why nothing went stays in the window, with the way to where the folder is chosen */
  await rename(disk, `${disk} 1`);
  await writeFile(join(root, 'assets/photo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  await writeFile(join(root, 'film.html'), (await readFile(join(root, 'film.html'), 'utf8')).replace('</body>', '<section>\n  <img id="photo" src="assets/photo.png#t=0,2" at="6">\n</section>\n</body>'));
  await window.getByRole('button', { name: /^(Save and sync|Sync)$/ }).click();
  await says(/can’t use the shared folder: .*disk\./);
  await shot('disk-away');
  /* also once the window was closed: the button says it, and the window again when it is opened */
  await close();
  await page.getByRole('button', { name: 'Version history · The last sync didn’t go through', exact: true }).waitFor();
  await open();
  await says(/can’t use the shared folder/);
  await page.route('**/api/pick-folder', (route) => answer(route, { path: `${disk} 1` }));
  await press('Choose a folder on the shared disk');
  await says('Sent 1 version.');
  /* a folder with none of the film's footage is asked about */
  const picked = [join(scratch, 'elsewhere'), `${disk} 1`];
  await mkdir(picked[0]);
  await page.route('**/api/pick-folder', (route) => answer(route, { path: picked.shift() }));
  await press('People');
  await press('Change', people);
  const wrong = page.getByRole('dialog', { name: 'Use “elsewhere” for the footage?', exact: true });
  await wrong.waitFor();
  await shot('folder');
  await press('Choose another folder', wrong);
  await people.getByText(/disk 1$/).waitFor();
  await people.getByRole('button', { name: 'Close', exact: true }).last().click();
  /* a picture the film plays, gone from its folder: said, and there again with one press */
  await unlink(join(root, 'assets/c.svg'));
  await press('Save and sync');
  await says(/files that are gone from its folder: c\.svg/);
  await shot('gone');
  await press('Put them back and sync');
  await says('Same as the shared film');
  await readFile(join(root, 'assets/c.svg'));
  await openShared(bo, { url: hub, name: 'Bo', footage: `${disk} 1` });
  await has(bo, TAB, 'ab');

  /* Bo's work in both timelines arrives in the open one, and what Ana did there by hand before does not undo it */
  await close();
  for (const id of 'def') await picture(bo, id);
  await writeFile(join(bo, TAB), film('../../', ['a', 0, 2], ['b', 2, 4], ['d', 4, 7]));
  await writeFile(join(bo, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['c', 4, 6], ['e', 6, 8]));
  await sync(bo);
  /* a sync that turns out to need signing in once the window is closed: the button says that it did not go through */
  let answerNow;
  const asked = new Promise((done) => { answerNow = done; });
  await page.route('**/history/sync', async (route) => { await asked; await answer(route, { error: 'x', code: 'signed-out' }, 401); }, { times: 1 });
  await open();
  await window.getByRole('button', { name: /^(Save and sync|Sync)$/ }).click();
  await close();
  answerNow();
  await page.getByRole('button', { name: 'Version history · The last sync didn’t go through', exact: true }).waitFor();
  /* told on the button, the window closed */
  await page.reload();
  await page.getByRole('button', { name: 'Version history · Bo sent 1 version (Timeline 01, Second)', exact: true }).waitFor();
  await shot('waiting');
  await open();
  await window.getByText('Bo sent 1 version (Timeline 01, Second)', { exact: true }).waitFor();
  await press('Sync');
  await says('Got 1 version.');
  /* Bo's version says which timelines it changed, and plays each */
  await window.getByRole('button', { name: /Bo’s changes.*Timeline 01, Second/ }).click();
  const shown = window.locator('[data-version-timelines]');
  await plays(window, 'abce');
  await press('Second', shown);
  await plays(window, 'abd');
  await shot('version');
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

  /* both change both timelines: each watched, asked, nothing touched until answered; then theirs in one and hers in the other, then taken back */
  await front.getByRole('tab', { name: 'Timeline 01' }).click();
  await block('e').waitFor();
  await block('c').waitFor({ state: 'detached' });
  await drop('b');
  await has(root, 'film.html', 'ae');
  await sync(bo);
  await writeFile(join(root, TAB), film('../../', ['a', 0, 3], ['d', 4, 7]));
  await writeFile(join(bo, 'film.html'), film('', ['a', 0, 2], ['b', 2, 4], ['f', 4, 9]));
  await writeFile(join(bo, TAB), film('../../', ['a', 0, 2], ['d', 4, 7], ['e', 7, 9]));
  await sync(bo, {}).then((r) => assert.ok(!('conflicts' in r)));
  await open();
  await press('Save and sync');
  const choose = page.getByRole('dialog', { name: 'Which one do you want to keep?', exact: true });
  const one = choose.getByRole('group', { name: 'Timeline 01', exact: true }), other = choose.getByRole('group', { name: 'Second', exact: true });
  await one.getByText('You and Bo both changed this.').waitFor();
  if (await one.getByRole('button', { name: 'Watch both', exact: true }).count()) await press('Watch both', one);
  await plays(side(one, 'mine'), 'ae');
  await plays(side(one, 'theirs'), 'abf');
  await shot('choose');
  await press('Watch both', other);
  await plays(side(other, 'mine'), 'ad');
  await plays(side(other, 'theirs'), 'ade');
  assert.equal(await choose.getByRole('button', { name: 'Sync', exact: true }).isDisabled(), true);
  await has(root, 'film.html', 'ae');
  await one.getByLabel('Keep Bo’s').check();
  await other.getByLabel('Keep mine').check();
  await shot('chosen');
  await press('Sync', choose);
  await says(/Got 1 version\./);
  await has(root, 'film.html', 'abf');
  await has(root, TAB, 'ad');
  /* the window shows the film as it is now */
  await window.getByText('00:00 / 00:09', { exact: true }).waitFor();
  await shot('synced');
  /* not over what was changed since: said, with the version from before it one press away */
  await writeFile(join(root, TAB), film('../../', ['a', 0, 2]));
  await press('Undo last sync');
  await says(/You changed the film after that sync/);
  await press('Show that version');
  await window.getByText(/You changed the film after that sync/).waitFor({ state: 'detached' });
  await shot('undo-refused');
  await window.getByRole('button', { name: /^Yours, before syncing/, pressed: true }).waitFor();
  await plays(window, 'ae');
  await writeFile(join(root, TAB), film('../../', ['a', 0, 3], ['d', 4, 7]));
  await press('Undo last sync');
  await says('The film is as it was before the sync.');
  await has(root, 'film.html', 'ae');
  await close();
  await block('e').waitFor();
  assert.equal(await block('f').count(), 0);

  /* back at an older version: said, with the way to the newest in place of a sync that would be refused; also when GitHub
     answers only after that how things stood before */
  await page.route('**/history/sharing?look*', async (route) => { const response = await route.fetch(); await new Promise((done) => setTimeout(done, 3000)); await route.fulfill({ response }); });
  const answered = page.waitForResponse(/\/history\/sharing\?look/);
  await open();
  await window.getByRole('button', { name: /Yours, before syncing/ }).last().click();
  await press('Restore this version');
  const restore = page.getByRole('dialog', { name: /^Restore/ });
  await restore.getByText(/All timelines go back, with the others’ work in them\./).waitFor();
  await restore.getByRole('button', { name: 'Restore this version', exact: true }).click();
  await window.getByRole('button', { name: /^Current edits/ }).click();
  await answered;
  await window.getByText(/An older version of the shared film/).waitFor();
  await shot('older');
  await press('Go to the newest version');
  await window.getByRole('button', { name: 'Sync', exact: true }).waitFor();
  await has(root, 'film.html', 'ae');

  /* the same, and something changed there: that can go on the newest, with nobody taken back */
  await press('Sync');
  await one.getByLabel('Keep Bo’s').check();
  await other.getByLabel('Keep Bo’s').check();
  await press('Sync', choose);
  await says(/Got 1 version\./);
  await window.getByRole('button', { name: /Bo’s changes/ }).last().click();
  await press('Restore this version');
  await restore.getByRole('button', { name: 'Restore this version', exact: true }).click();
  await window.getByRole('button', { name: /^Current edits/ }).click();
  await picture(root, 'g');
  await mkdir(join(root, 'timelines/Third'));
  await writeFile(join(root, 'timelines/Third/film.html'), film('../../', ['g', 0, 2]));
  await window.getByRole('button', { name: 'Save and sync', exact: true }).click();
  const back = page.getByRole('dialog', { name: 'Take everyone back?', exact: true });
  await back.waitFor();
  await shot('back');
  await press('Keep the newest, add mine', back);
  await says('Sent 1 version.');
  await has(root, 'film.html', 'abf');
  await has(root, 'timelines/Third/film.html', 'g');

  /* only a new name that Bo gave a timeline: its tab says it */
  await sync(bo);
  await renameTimeline(bo, 'timelines/Second', 'The storm');
  await sync(bo);
  await press('Sync');
  await says('Got 1 version.');
  await close();
  await front.getByRole('tab', { name: 'The storm', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
