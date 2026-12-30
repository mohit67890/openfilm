import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@openfilm/film';
import { openProject } from 'openfilm/kernel/server/projects';
import { startStudio } from 'openfilm/server';

const GRAPHIC = `<!doctype html>
<link rel="stylesheet" href="look.css">
<style>:root { --ink: #abcdef } p { color: var(--ink) }</style>
<p id="word" data-at="1.5">First</p><p id="next">Then</p>
<script type="module">
const FADE = [2.2, 2.4], word = document.querySelector('#word'), next = document.querySelector('#next');
window.film = {
  width: 640, height: 360, duration: 4,
  frame(t) {
    document.body.dataset.t = t.toFixed(1);
    word.style.opacity = t < word.dataset.at ? 0 : 1;
    next.style.opacity = Math.min(1, Math.max(0, (t - FADE[0]) / (FADE[1] - FADE[0])));
  },
};
</script>
`;

test("a graphic's parts, on the timeline, the picture and beside it, and its code: each change saved into the film as one step", { timeout: 90_000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'of-code-tab-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map((name) => [`OPENFILM_${name}`, process.env[`OPENFILM_${name}`]]));
  for (const name of names) process.env[`OPENFILM_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    /* a timeline's graphic kept in the project's folder, not the timeline's: named with `../../` */
    const root = join(process.env.OPENFILM_LIBRARY, 'Coded'), timeline = join(root, 'timelines/one');
    await mkdir(join(root, 'graphics'), { recursive: true });
    await mkdir(timeline, { recursive: true });
    const file = join(root, 'graphics/word.html');
    await writeFile(file, GRAPHIC);
    await writeFile(join(root, 'graphics/look.css'), '#word { font-size: 64px }');
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 640, h: 360 }, tracks: [] }));
    await writeFile(join(timeline, 'film.html'), filmHtml({ stage: { w: 640, h: 360 }, tracks: [{ clips: [{ id: 'word', src: '../../graphics/word.html', at: 1, time: [1, 3] }] }] }));
    const project = await openProject(timeline);
    studio = await startStudio({ port: 0, openBrowser: () => {} });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
    page.setDefaultTimeout(15_000);
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    await page.locator('[data-page-front] [data-viewer-picture] iframe[title="film"]:not([data-loading])').waitFor();
    await page.locator('[data-page-front] [data-block-kind="mg"]').click({ button: 'right', position: { x: 20, y: 8 } });
    await page.getByRole('menuitem', { name: 'Edit graphic' }).click();

    const code = page.locator('[data-code-editor]'), drawn = page.frameLocator('[data-code-page="shown"]');
    /** `text` typed in place of `was`, found by the editor's own find. */
    const type = async (was, text) => {
      await code.locator('textarea').first().focus();
      await page.keyboard.press('ControlOrMeta+f');
      await code.locator('.find-widget.visible textarea').first().fill(was);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await code.locator('.find-widget.visible').waitFor({ state: 'detached' });
      await page.keyboard.insertText(text);
    };
    const undo = page.getByRole('button', { name: /^Undo/ }).first();
    const until = async (text, why) => { for (let i = 0; await readFile(file, 'utf8') !== text; i++) { assert.ok(i < 100, `${why}: ${await readFile(file, 'utf8')}`); await page.waitForTimeout(100); } };
    const film = page.frameLocator('[data-page-front] [data-viewer-picture] iframe[title="film"]:not([data-loading])').frameLocator('iframe[src*="word.html"]');
    const at = () => page.locator('[data-page-front] [role="slider"][aria-label="Drag the playhead"]').getAttribute('aria-valuenow').then(Number);

    /* a bar for each thing on it: clicked, the film goes to it and it is in hand on the picture, with when it comes and goes */
    const bar = (label) => page.locator(`[data-parts-lane] [data-part="${label}"]`), times = page.locator('[data-part-times]');
    await bar('Then').click();
    await times.locator('[data-part-time="from"] input').waitFor();
    assert.ok(await at() > 2200, `the film is where it is on screen: ${await at()}`);
    await page.locator('[data-parts-lane] [data-part="Then"][aria-pressed="true"]').waitFor();
    const appears = times.getByRole('textbox', { name: 'Appears' });
    assert.equal(await appears.inputValue(), '00:00:02:07');
    await appears.fill('00:00:02:16');
    await appears.press('Enter');
    await until(GRAPHIC.replace('[2.2, 2.4]', '[2.5, 2.7]'), 'its fade is as long as it was, later');
    await undo.click();
    await until(GRAPHIC, "the film's undo takes it back");
    await page.locator('[data-part-note="to"]', { hasText: 'There to the graphic’s end' }).waitFor();

    /* an end dragged; it is still in hand after, and set to the playhead from there */
    await bar('First').click();
    const end = page.locator('[data-parts-lane] > div', { has: page.locator('[data-part="First"]') }).locator('[data-side="from"]');
    await end.waitFor();
    const whole = await bar('First').boundingBox(), grip = await end.boundingBox();
    await page.mouse.move(grip.x + 4, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x + 4 + whole.width / 6, grip.y + 8, { steps: 4 });
    await page.mouse.move(grip.x + 4 + whole.width / 3, grip.y + 8, { steps: 4 });
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'dragging writes nothing');
    await page.mouse.up();
    await until(GRAPHIC.replace('data-at="1.5"', 'data-at="2"'), 'the end dragged half a second on');
    await undo.click();
    await until(GRAPHIC, 'undone');
    const now = Math.round(await at() / 10) / 100;
    await times.getByRole('button', { name: 'Appears: Set to the playhead' }).click();
    await page.waitForFunction(() => document.querySelector('[data-code-scan]') === null);
    for (let i = 0; await readFile(file, 'utf8') === GRAPHIC; i++) { assert.ok(i < 100); await page.waitForTimeout(50); }
    assert.ok(Math.abs(Number(/data-at="([\d.]+)"/.exec(await readFile(file, 'utf8'))[1]) - now) < .05, 'come at the playhead');
    await undo.click();
    await until(GRAPHIC, 'undone');

    /* the whole graphic's colors: on the film as they are picked, kept when let go */
    await times.getByRole('button', { name: 'All of word' }).click();
    await page.getByRole('tab', { name: 'Graphic' }).click();
    assert.deepEqual(await page.getByRole('list', { name: 'Parts' }).getByRole('button').allInnerTexts().then((all) => all.map((one) => one.split('\n')[0])), ['First', 'Then']);
    /* its words typed in the list: on the film as they are typed, kept with the clip as those typed on the picture are */
    const list = page.getByRole('list', { name: 'Parts' }), row = (name) => list.getByRole('button', { name }), box = list.getByRole('textbox');
    const cut = () => readFile(join(timeline, 'film.html'), 'utf8'), cutWas = await cut();
    const settled = async (ready, why) => { for (let i = 0; !await ready(); i++) { assert.ok(i < 100, why); await page.waitForTimeout(50); } };
    await row('First').dblclick({ position: { x: 40, y: 12 } });
    assert.equal(await box.inputValue(), 'First');
    await box.fill('Given up');
    await film.locator('#word', { hasText: 'Given up' }).waitFor({ state: 'attached' });
    await box.press('Escape');
    await film.locator('#word', { hasText: 'First' }).waitFor({ state: 'attached' });
    assert.equal(await cut(), cutWas, 'given up, nothing is written');
    await row('First').dblclick({ position: { x: 40, y: 12 } });
    await box.fill('Typed here');
    await box.press('Enter');
    await row('Typed here').waitFor();
    assert.match(await cut(), /Typed here/);
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'the graphic itself is as it was');
    await undo.click();
    await row('First').waitFor();
    await settled(async () => await cut() === cutWas, 'one step of the undo');
    /* and when it comes, in the same place */
    await row('Then').locator('time').dblclick();
    await box.first().waitFor();
    assert.deepEqual(await box.evaluateAll((all) => all.map((one) => one.value)), ['00:02:07']);
    await box.first().fill('00:02:16');
    await box.first().press('Enter');
    await until(GRAPHIC.replace('[2.2, 2.4]', '[2.5, 2.7]'), 'later, from the list');
    await undo.click();
    await until(GRAPHIC, 'undone');
    await row('Then').waitFor();
    const ink = () => film.locator('#word').evaluate((e) => getComputedStyle(e).color), first = await ink();
    await page.getByRole('button', { name: 'Ink', exact: true }).click();
    const picker = await page.locator('[data-color-picker] .cursor-crosshair').boundingBox();
    await page.mouse.move(picker.x + picker.width / 2, picker.y + picker.height / 2);
    await page.mouse.down();
    await page.mouse.move(picker.x + picker.width - 4, picker.y + 4, { steps: 4 });
    for (let i = 0; await ink() === first; i++) { assert.ok(i < 40, 'seen on the film while it is dragged'); await page.waitForTimeout(50); }
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'not kept yet');
    await page.mouse.up();
    for (let i = 0; await readFile(file, 'utf8') === GRAPHIC; i++) { assert.ok(i < 100, 'kept when let go'); await page.waitForTimeout(50); }
    assert.equal((await readFile(file, 'utf8')).replace(/--ink: #[0-9a-f]{6} /, '--ink: #abcdef '), GRAPHIC);
    await page.getByRole('button', { name: 'Close' }).click();
    await undo.click();
    await until(GRAPHIC, 'undone');
    for (let i = 0; await ink() !== first; i++) { assert.ok(i < 100, `the film has its own color again: ${await ink()}`); await page.waitForTimeout(50); }

    /* a copy on the timeline has a page of its own, one step with it */
    const before = await cut(), second = join(root, 'graphics/word 2.html');
    await page.locator('[data-page-front] [data-block-kind="mg"]').click({ position: { x: 20, y: 8 } });
    await page.keyboard.press('ControlOrMeta+d');
    await settled(async () => (await cut()).includes('graphics/word 2.html'), 'the copy is on its own page');
    assert.equal(await readFile(second, 'utf8'), GRAPHIC);
    await undo.click();
    await settled(async () => await cut() === before, 'one step of the undo');
    await assert.rejects(readFile(second), { code: 'ENOENT' });

    /* kept as a template from here; what is changed in it afterwards is changed where it is opened by itself */
    await page.locator('[data-page-front] [data-block-kind="mg"]').click({ button: 'right', position: { x: 20, y: 8 } });
    await page.getByRole('menuitem', { name: 'Edit graphic' }).click();
    const keeping = page.locator('[data-code-template]'), pack = join(process.env.OPENFILM_SAVED, 'OpenFilm Packs/My presets/word');
    await keeping.getByRole('button', { name: 'Save as template' }).click();
    await keeping.getByText('“word” is saved in My templates').waitFor();
    assert.equal(await readFile(join(pack, 'files/word.html'), 'utf8'), GRAPHIC);
    await settled(async () => (await cut()).includes('data-template='), 'the clip says which it is of');
    assert.equal(await keeping.getByRole('button', { name: 'Save template' }).count(), 0);
    const asked = await fetch(`${studio.origin}/api/saved/template`, { method: 'POST', headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' }, body: JSON.stringify({ path: 'saved/OpenFilm Packs/My presets/word' }) });
    const { project: alone } = await asked.json(), other = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
    await other.goto(`${studio.origin}/projects/${alone.id}?key=${studio.key}`);
    await other.getByText('You are editing the template “word”').waitFor();
    const [, src] = /src="([^"#]+)/.exec(await readFile(join(alone.path, 'film.html'), 'utf8'));
    await writeFile(join(alone.path, src), GRAPHIC.replace('#abcdef', '#123456'));
    await other.getByRole('button', { name: 'Save template' }).click();
    await other.getByText('“word” is saved. The version before').waitFor();
    assert.equal(await readFile(join(pack, 'files/word.html'), 'utf8'), GRAPHIC.replace('#abcdef', '#123456'));
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'the film has its own');
    await other.close();

    /* put on the timeline from its menu: over what is there, which stays where it is */
    const kept = await cut();
    await keeping.getByRole('button', { name: 'Show' }).click();
    const template = page.locator('[data-media-path="saved/OpenFilm Packs/My presets/word"]:visible');
    await template.getByRole('button', { name: 'Edit template' }).waitFor();
    await template.click();
    await page.locator('[data-source-preview]').waitFor();
    await template.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Add to timeline' }).click();
    await settled(async () => await cut() !== kept, 'the template is on the timeline');
    const tracks = (await cut()).split('<section').slice(1), was = kept.split('<section').slice(1);
    assert.equal(tracks.length, was.length + 1);
    assert.match(tracks[0], /src="saved\/[^"]*word\.html/);
    assert.equal(tracks[1], was[0], 'moved by nothing');
    await page.locator('[data-source-preview]').waitFor({ state: 'detached' });
    await undo.click();
    await settled(async () => await cut() === kept, 'one step of the undo');
    await page.locator('[data-page-front] [data-block-kind="mg"]').click({ button: 'right', position: { x: 20, y: 8 } });
    await page.getByRole('menuitem', { name: 'Edit graphic' }).click();

    await page.getByRole('radio', { name: 'Code', exact: true }).click();
    await drawn.locator('#word', { hasText: 'First' }).waitFor();
    assert.equal(await drawn.locator('#word').evaluate((e) => getComputedStyle(e).fontSize), '64px', 'what the page names beside it is found');
    await page.getByRole('slider', { name: 'Position in the graphic' }).fill('2000');
    await drawn.locator('body[data-t="2.0"]').waitFor();
    await type('>First', '>Second');
    await drawn.locator('#word', { hasText: 'Second' }).waitFor();
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'typing writes nothing');
    await page.keyboard.press('ControlOrMeta+s');
    await page.locator('[data-code-unsaved]').waitFor({ state: 'detached' });
    assert.equal(await readFile(file, 'utf8'), GRAPHIC.replace('First', 'Second'));
    await film.locator('#word', { hasText: 'Second' }).waitFor({ state: 'attached' });
    await undo.click();
    await drawn.locator('#word', { hasText: 'First' }).waitFor();
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, "the film's undo takes the save back");

    await type('document.body.dataset.t =', 'nothing.here =');
    const problem = page.locator('[data-code-problem]');
    await problem.filter({ hasText: 'Line 10: nothing is not defined' }).waitFor();
    assert.equal(await drawn.locator('#word').innerText(), 'First', 'the last picture that could be drawn stays');

    /* changed by someone else over what is typed: neither is lost, and which stays is asked */
    await writeFile(file, GRAPHIC.replace('First', 'Third'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('[data-code-elsewhere]').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true);
    const look = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await writeFile(file, GRAPHIC);
    await look();
    await page.locator('[data-code-elsewhere]').waitFor({ state: 'detached' });
    await writeFile(file, GRAPHIC.replace('First', 'Third'));
    await look();
    await page.getByRole('button', { name: 'Load that version' }).click();
    await drawn.locator('#word', { hasText: 'Third' }).waitFor();
    await problem.waitFor({ state: 'detached' });
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true });
  }
});
