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
<p id="word" data-at="1.5" style="color: #abcdef">First</p>
<script type="module">
window.film = {
  width: 640, height: 360, duration: 4,
  frame(t) {
    document.body.dataset.t = t.toFixed(1);
  },
};
</script>
`;

test("a graphic's controls and its code: drawn as it is changed, saved into the film as one step, an error at its line", { timeout: 90_000 }, async () => {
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
    await drawn.locator('#word', { hasText: 'First' }).waitFor();
    assert.equal(await drawn.locator('#word').evaluate((e) => getComputedStyle(e).fontSize), '64px', 'what the page names beside it is found');
    await page.getByRole('slider', { name: 'Position in the graphic' }).fill('2000');
    await drawn.locator('body[data-t="2.0"]').waitFor();

    /* its controls: words clicked on are in hand below, shown as typed and kept with Enter, each change one undo */
    const undo = page.getByRole('button', { name: /^Undo/ }).first();
    const until = async (text, why) => { for (let i = 0; await readFile(file, 'utf8') !== text; i++) { assert.ok(i < 100, why); await page.waitForTimeout(100); } };
    const box = await drawn.locator('#word').boundingBox();
    await page.mouse.click(box.x + 12, box.y + box.height / 2);
    const words = page.locator('[data-code-words]:focus');
    await words.waitFor();
    assert.equal(await words.inputValue(), 'First');
    await words.fill('Mine & yours');
    await drawn.locator('#word', { hasText: 'Mine & yours' }).waitFor();
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'typing writes nothing');
    await words.press('Enter');
    await until(GRAPHIC.replace('First', 'Mine &amp; yours'), 'kept with Enter');
    await undo.click();
    await until(GRAPHIC, "the film's undo takes it back");
    /* right after an undo, and one right after the other: each is made in the file as it is by then */
    await page.getByRole('textbox', { name: 'Color', exact: true }).fill('00ff00');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'First: Set to the playhead' }).click();
    await until(GRAPHIC.replace('#abcdef', '#00ff00').replace('data-at="1.5"', 'data-at="2"'), 'both are kept');
    await undo.click();
    await undo.click();
    await until(GRAPHIC, 'two undos');

    await page.getByRole('radio', { name: 'Code', exact: true }).click();
    await type('First', 'Second');
    await drawn.locator('#word', { hasText: 'Second' }).waitFor();
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, 'typing writes nothing');
    await page.keyboard.press('ControlOrMeta+s');
    await page.locator('[data-code-unsaved]').waitFor({ state: 'detached' });
    assert.equal(await readFile(file, 'utf8'), GRAPHIC.replace('First', 'Second'));
    const film = page.frameLocator('[data-page-front] [data-viewer-picture] iframe[title="film"]:not([data-loading])').frameLocator('iframe[src*="word.html"]');
    await film.locator('#word', { hasText: 'Second' }).waitFor({ state: 'attached' });
    await undo.click();
    await drawn.locator('#word', { hasText: 'First' }).waitFor();
    assert.equal(await readFile(file, 'utf8'), GRAPHIC, "the film's undo takes the save back");

    await type('document.body.dataset.t =', 'nothing.here =');
    const problem = page.locator('[data-code-problem]');
    await problem.filter({ hasText: 'Line 8: nothing is not defined' }).waitFor();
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
