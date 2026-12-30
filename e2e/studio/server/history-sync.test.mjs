/** Two people with one film (history-sync.mjs): each a folder of their own, and a repository in a folder between them. */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import './own-temp.mjs';
import { checkoutVersion, log, restoreFiles, saveVersion, status } from '../../../packages/openfilm/studio/server/history.mjs';
import { addressFor, footageAt, isShared, openShared, placeOf, shareAt, sharingStatus, sizeToSend, sync, undoSync } from '../../../packages/openfilm/studio/server/history-sync.mjs';
import { disk } from '../../../packages/openfilm/studio/server/history-store.mjs';
import { historyHooks } from '../../../packages/openfilm/studio/server/plugin-hooks.mjs';
import { editProjectFilm, settleProjectFilm } from '../../../plugins/film/server/film.mjs';
import { writePartFilm } from '../../../plugins/film/server/parts.mjs';
import { createTimeline, deleteTimeline, listTimelines, makeMainTimeline, renameTimeline } from '../../../plugins/film/server/timelines.mjs';
import { readFilmFile } from '../../../plugins/film/lib/film-doc.mjs';
import { writeSocial } from '../../../plugins/film/server/social.mjs';

before(() => {
  process.env.OPENFILM_TRASH_DIR = mkdtempSync(join(tmpdir(), 'of-sync-trash-'));
  process.env.OPENFILM_HOME = mkdtempSync(join(tmpdir(), 'of-sync-home-'));
  process.env.OPENFILM_SYNC_FOLDERS = '1';
});

const film = (...clips) => `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=1920, height=1080">\n</head>\n<body>\n${clips.map((c) => `<section>\n${c}\n</section>`).join('\n')}\n</body>\n</html>\n`;
const clip = (id, at, src = 'assets/shot.mp4') => `  <video id="${id}" src="${src}#t=0,4" at="${at}"></video>`;
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const read = (root, path) => readFileSync(join(root, path), 'utf8');
const json = (root, path) => JSON.parse(read(root, path));
const at = (root, path, id) => Number(new RegExp(`id="${id}"[^>]* at="([^"]+)"`).exec(read(root, path))?.[1]);
const swap = (root, path, a, b) => { const text = read(root, path); assert.ok(text.includes(a), `${path} has ${a}`); writeFileSync(join(root, path), text.replace(a, b)); };
const page = (id, at, src) => `  <iframe id="${id}" src="${src}#t=0,3" at="${at}"></iframe>`;
const still = (id, at, src) => `  <img id="${id}" src="${src}#t=0,3" at="${at}">`;
/** The file a clip of the timeline in `folder` plays, by its path in the project. */
const plays = (root, folder, id) => join(folder, new RegExp(`id="${id}" src="([^"#]+)`).exec(read(root, join(folder, 'film.html')))?.[1] ?? '?');
const marks = (root, folder) => { const path = join(folder, '.openfilm/markers.json'); return existsSync(join(root, path)) ? json(root, path).map((m) => m.name) : []; };
const answer = ({ conflicts }, keep) => ({ choices: conflicts.flatMap((c) => c.files.map((f) => ({ ...f, keep }))) });
const code = (want) => (e) => { assert.equal(e.code, want, e.stack); return true; };
/** Every file of a project's folder but Studio's own at the top, by its path. */
const files = (root, under = '') => Object.fromEntries(readdirSync(join(root, under), { withFileTypes: true }).flatMap((e) => {
  const path = under ? `${under}/${e.name}` : e.name;
  if (path === '.openfilm') return ['timelines.json', 'markers.json'].filter((n) => existsSync(join(root, path, n))).map((n) => [`${path}/${n}`, read(root, `${path}/${n}`)]);
  return e.isDirectory() ? Object.entries(files(root, path)) : [[path, readFileSync(join(root, path)).toString('base64')]];
}));
const git = (root, ...args) => execFileSync('git', ['--git-dir', join(root, '.openfilm/history'), ...args], { encoding: 'utf8' }).trim();

const TAB = 'timelines/Clip 2/film.html', COVER = 'covers/Wide/film.html';
/** Ana shares a film of two timelines, its footage on a disk both reach; Bo opens it. `more`: what else hers has. */
async function pair({ media = 'a shot', more = (_root) => {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'of-sync-'))), hub = join(dir, 'hub.git'), ana = join(dir, 'ana'), bo = join(dir, 'bo'), footage = join(dir, 'disk');
  mkdirSync(footage);
  execFileSync('git', ['init', '-q', '--bare', hub]);
  for (const root of [ana, bo]) mkdirSync(join(root, '.openfilm'), { recursive: true });
  put(ana, 'film.html', film(clip('one', 0), clip('two', 10)));
  put(ana, TAB, film(clip('a', 0, '../../assets/tab.mp4'), clip('b', 10, '../../assets/tab.mp4')));
  put(ana, COVER, film(clip('c', 0, '../../assets/cover.mp4')));
  put(ana, 'assets/cover.mp4', 'only the cover has this');
  put(ana, 'assets/shot.mp4', media);
  put(ana, 'assets/tab.mp4', 'only the second timeline has this');
  put(ana, '.openfilm/timelines.json', JSON.stringify({ main: 'Whole', names: { 'timelines/Clip 2': 'Second' }, order: ['', 'timelines/Clip 2'] }));
  put(ana, 'timelines/Clip 2/.openfilm/markers.json', JSON.stringify([{ id: 'm1', t: 3, name: 'look here', color: 'red' }]));
  more(ana);
  await shareAt(ana, { url: hub, name: 'Ana', footage });
  await sync(ana);
  await openShared(bo, { url: hub, name: 'Bo', footage });
  return { dir, hub, ana, bo, footage };
}
const sound = (...roots) => { for (const root of roots) git(root, 'fsck', '--no-dangling', '--strict'); };

test('a film shared and opened elsewhere is the same film: every timeline and cover, their media, names and markers', async () => {
  const { hub, ana, bo } = await pair();
  assert.deepEqual(files(bo), files(ana));
  assert.equal(json(bo, 'timelines/Clip 2/.openfilm/markers.json')[0].name, 'look here');
  assert.equal(read(bo, 'assets/tab.mp4'), 'only the second timeline has this');
  assert.equal((await status(bo)).changes, null, 'nothing to save after it');
  const { versions } = await log(bo);
  assert.deepEqual(versions.map((v) => [v.by, v.shared]), [['Ana', true]]);
  assert.deepEqual(await sync(bo), { sent: 0, got: 0, before: null });
  sound(ana, bo);
  assert.deepEqual([await isShared(hub), await isShared(`${hub}-none`)], [true, false]);
  /* not being able to look is no answer: the film would come as a copy tied to nobody's */
  writeFileSync(join(hub, 'config'), 'not settings');
  await assert.rejects(isShared(hub));
});

test('two people in two timelines at once: both keep both, whoever syncs first', async () => {
  const { ana, bo } = await pair();
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  swap(bo, TAB, 'at="10"', 'at="14"');
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await sync(ana);
  assert.deepEqual(await sharingStatus(bo, { look: true }).then(({ get, from, parts }) => [get, from, parts]), [1, ['Ana'], ['Whole']]);
  assert.equal((await sync(bo)).got, 1);
  assert.equal((await sync(ana)).got, 1);
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [12, 14]);
  assert.equal(read(ana, 'assets/new.mp4'), 'Bo brought this');
  assert.deepEqual(files(ana), files(bo));
  assert.deepEqual(await sharingStatus(ana, { look: true }).then(({ send, get }) => [send, get]), [0, 0]);
  assert.deepEqual((await log(ana)).versions.filter((v) => v.by === 'Bo' && v.kind === 'sync').map((v) => v.told.parts), [[{ folder: 'timelines/Clip 2', name: 'Second' }]], 'a version says which timeline it changed');
  sound(ana, bo);
});

test('both give a new thing one name: each has both, their own beside the other\'s, and every timeline plays what it did', async () => {
  const { ana, bo } = await pair();
  for (const [root, id] of [[ana, 'hers'], [bo, 'his']]) {
    await createTimeline(root, { name: 'Timeline 03' });
    const folder = 'timelines/Timeline 03';
    const { value } = readFilmFile(film(clip(id, 0, '../../assets/shot.mp4')));
    const part = await writePartFilm(root, 'Titles', value);
    put(root, `${folder}/film.html`, film(still(id, 0, '../../assets/image.png'), page('p', 5, `../../${part}/film.html`)));
    put(root, 'assets/image.png', `${id} picture`);
  }
  /* names most disks take for one */
  put(ana, 'assets/Café.mp4', 'her café');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/Café.mp4');
  put(bo, 'assets/cafe\u0301.mp4', 'his café');
  put(bo, 'assets/cafe\u0301.vtt', 'WEBVTT');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/cafe\u0301.mp4');
  await sync(ana);
  const { renamed } = await sync(bo);
  assert.deepEqual(renamed.map((r) => r.to.normalize('NFC')).sort(), ['Timeline 03 (Bo)', 'Titles-Bo', 'café-Bo.mp4', 'image-Bo.png']);
  await sync(ana);
  for (const root of [ana, bo]) {
    const tabs = (await listTimelines(root)).filter((t) => t.name.startsWith('Timeline 03'));
    assert.deepEqual(tabs.map((t) => t.name).sort(), ['Timeline 03', 'Timeline 03 (Bo)']);
    for (const { folder, name } of tabs) {
      const id = name === 'Timeline 03' ? 'hers' : 'his';
      assert.equal(read(root, plays(root, folder, id)), `${id} picture`);
      assert.match(read(root, plays(root, folder, 'p')), new RegExp(`id="${id}"`), 'its compound clip too');
    }
    assert.deepEqual([read(root, plays(root, '', 'one')), read(root, plays(root, 'timelines/Clip 2', 'a'))], ['her café', 'his café']);
    assert.ok(existsSync(join(root, plays(root, 'timelines/Clip 2', 'a').replace(/mp4$/, 'vtt'))), 'with its subtitles');
    assert.equal((await status(root)).changes, null);
  }
  assert.deepEqual(await sync(bo), { sent: 0, got: 0, before: null });

  /* another take in the place of one, its name told from it by a capital alone, while the other uses the first */
  const { ana: her, bo: him } = await pair();
  unlinkSync(join(her, 'assets/shot.mp4'));
  put(her, 'assets/Shot.mp4', 'another take');
  put(her, 'film.html', film(clip('one', 0, 'assets/Shot.mp4')));
  swap(him, TAB, '../../assets/tab.mp4', '../../assets/shot.mp4');
  await sync(her);
  assert.deepEqual((await sync(him)).renamed, [{ from: 'shot.mp4', to: 'shot-2.mp4' }]);
  await sync(her);
  for (const root of [her, him]) assert.deepEqual([read(root, plays(root, '', 'one')), read(root, plays(root, 'timelines/Clip 2', 'a')), (await status(root)).changes], ['another take', 'a shot', null]);
});

test('a compound clip in a timeline and one in the main timeline, both of the name the editor gives: each stays what it was', async () => {
  const { ana, bo } = await pair(), second = 'timelines/Clip 2';
  const compound = async (root, folder, id) => {
    const up = folder && '../../', { value } = readFilmFile(film(clip(`in-${id}`, 0, `../../${up}assets/shot.mp4`)));
    const path = await writePartFilm(join(root, folder), 'compound', value);
    swap(root, join(folder, 'film.html'), '</body>', `<section>\n${page(id, 20, `${path}/film.html`)}\n</section>\n</body>`);
  };
  await compound(ana, second, 'tab');
  await compound(ana, '', 'hers');
  await compound(bo, '', 'his');
  await sync(bo);
  const { renamed } = await sync(ana, answer(await sync(ana), 'mine'));
  await sync(bo);
  assert.deepEqual(renamed, [{ from: 'compound', to: 'compound-Ana' }]);
  for (const root of [ana, bo]) for (const [folder, id] of [[second, 'tab'], ['', 'hers']]) assert.match(read(root, plays(root, folder, id)), new RegExp(`id="in-${id}"`));
  /* each makes another timeline the main one, which leaves its compound clip in the folder the old main one is in then */
  await createTimeline(bo, { name: 'Teaser' });
  await compound(bo, 'timelines/Teaser', 'teaser');
  await makeMainTimeline(bo, 'timelines/Teaser');
  await makeMainTimeline(ana, second);
  /* and hers has a new one of that name but for a capital, so that his folder gets another */
  await createTimeline(ana, { name: 'teaser' });
  await sync(ana);
  const asked = await sync(bo);
  if (asked.conflicts) await sync(bo, answer(asked, 'theirs'));
  await sync(ana);
  for (const root of [ana, bo]) {
    const where = Object.fromEntries((await listTimelines(root)).map((t) => [t.name, t.folder]));
    for (const [name, id] of [['Second', 'tab'], ['Whole', 'hers'], ['Teaser', 'teaser']]) assert.match(read(root, plays(root, where[name] ?? where[`${name} (Bo)`], id)), new RegExp(`id="in-${id}"`), name);
  }
  /* one puts the old main one back, the other makes a third that: a timeline with such a clip, changed by one of them, is no question */
  const next = await pair();
  await compound(next.ana, second, 'tab');
  await createTimeline(next.ana, { name: 'Third' });
  await makeMainTimeline(next.ana, second);
  for (const root of [next.ana, next.bo]) await sync(root);
  await makeMainTimeline(next.ana, 'timelines/Third');
  swap(next.ana, 'timelines/Third/film.html', 'at="10"', 'at="11"');
  await makeMainTimeline(next.bo, second);
  await sync(next.ana);
  assert.equal((await sync(next.bo)).conflicts, undefined);
  await sync(next.ana);
  for (const root of [next.ana, next.bo]) {
    const { folder } = (await listTimelines(root)).find((t) => t.name === 'Second');
    assert.equal(at(root, join(folder, 'film.html'), 'b'), 11);
    assert.match(read(root, plays(root, folder, 'tab')), /id="in-tab"/);
  }
});

test('footage one replaced under its name, while the other put the old one in a timeline: that plays what it did, beside the new', async () => {
  const { ana, bo } = await pair();
  put(ana, 'assets/shot.mp4', 'shot again');
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  put(bo, TAB, film(clip('a', 0, '../../assets/tab.mp4'), clip('b', 10, '../../assets/shot.mp4')));
  await sync(ana);
  const { renamed } = await sync(bo);
  await sync(ana);
  assert.deepEqual(renamed, [{ from: 'shot.mp4', to: 'shot-2.mp4', replaced: true }]);
  for (const root of [ana, bo]) assert.deepEqual([read(root, plays(root, '', 'one')), read(root, plays(root, 'timelines/Clip 2', 'b'))], ['shot again', 'a shot']);
  /* replaced where both have it, it is the new one for both */
  put(ana, 'assets/tab.mp4', 'tab again');
  await sync(ana);
  swap(bo, 'film.html', 'at="12"', 'at="13"');
  assert.equal((await sync(bo)).renamed, undefined);
  assert.equal(read(bo, plays(bo, 'timelines/Clip 2', 'a')), 'tab again');
});

test('a new timeline in the folder of one that was deleted, or of its name, is another: the other person\'s work never meets it', async () => {
  for (const first of ['ana', 'bo']) {
    /* hers is where the one that was the main one went, and he edits the other */
    const { ana, bo } = await pair();
    await makeMainTimeline(ana, 'timelines/Clip 2');
    await deleteTimeline(ana, 'timelines/Clip 2');
    assert.equal(await createTimeline(ana, { name: 'Clip 2' }), 'timelines/Clip 2');
    put(ana, TAB, film(clip('hers', 0, '../../assets/shot.mp4')));
    swap(bo, TAB, 'at="10"', 'at="14"');
    for (const root of first === 'ana' ? [ana, bo, ana] : [bo, ana, bo]) assert.ok('sent' in await sync(root), 'nothing to ask');
    for (const root of [ana, bo]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name).sort(), at(root, 'film.html', 'b'), at(root, TAB, 'hers')], [['Clip 2', 'Second'], 14, 0]);

    /* hers has the name of one he edits, but for a capital */
    await createTimeline(ana, { name: 'Teaser' });
    put(ana, 'timelines/Teaser/film.html', film(clip('old', 10, '../../assets/tab.mp4')));
    await sync(ana);
    await sync(bo);
    await deleteTimeline(ana, 'timelines/Teaser');
    const folder = await createTimeline(ana, { name: 'teaser' });
    put(ana, `${folder}/film.html`, film(clip('new', 0, '../../assets/tab.mp4')));
    swap(bo, 'timelines/Teaser/film.html', 'at="10"', 'at="17"');
    const [one, two] = first === 'ana' ? [ana, bo] : [bo, ana];
    await sync(one);
    const asked = await sync(two);
    assert.deepEqual(asked.conflicts.map((c) => [c.name, c.gone]), [['Teaser', two === ana ? 'mine' : 'theirs']], 'the one she deleted, and he changed');
    await sync(two, answer(asked, two === ana ? 'theirs' : 'mine'));
    await sync(one);
    for (const root of [ana, bo]) {
      const has = Object.fromEntries((await listTimelines(root)).map((t) => [t.name, read(root, join(t.folder, 'film.html'))]));
      assert.deepEqual(Object.keys(has).sort(), ['Clip 2', 'Second', 'Teaser', 'teaser']);
      assert.match(has.Teaser, /id="old"[^>]* at="17"/);
      assert.match(has.teaser, /id="new"/);
    }
  }

  /* one made and deleted here, in the folder of one the other sent: theirs is not taken for it */
  const { ana, bo } = await pair();
  await createTimeline(bo, { name: 'Teaser' });
  put(bo, 'timelines/Teaser/film.html', film(clip('t', 0, '../../assets/tab.mp4'), clip('u', 10, '../../assets/tab.mp4')));
  await sync(bo);
  await deleteTimeline(ana, await createTimeline(ana, { name: 'Teaser' }));
  await sync(ana);
  swap(bo, 'timelines/Teaser/film.html', 'at="10"', 'at="17"');
  assert.ok('sent' in await sync(bo), 'nothing to ask');
  await sync(ana);
  assert.equal(at(ana, 'timelines/Teaser/film.html', 'u'), 17);

  /* each makes one of that name, and makes it the main one: both are there */
  for (const [root, name, id] of [[ana, 'Intro', 'hers'], [bo, 'intro', 'his']]) {
    const folder = await createTimeline(root, { name });
    put(root, `${folder}/film.html`, film(clip(id, 0, '../../assets/tab.mp4')));
    await makeMainTimeline(root, folder);
  }
  await sync(ana);
  assert.ok('sent' in await sync(bo), 'nothing to ask');
  await sync(ana);
  for (const root of [ana, bo]) {
    const all = (await listTimelines(root)).map((t) => read(root, join(t.folder, 'film.html')));
    for (const id of ['one', 'a', 't', 'hers', 'his']) assert.equal(all.filter((text) => text.includes(`id="${id}"`)).length, 1, id);
  }

  /* one that was the main one, deleted by one of them and kept by the other under a new name: it is the same one still */
  const { ana: her, bo: him } = await pair();
  await makeMainTimeline(her, 'timelines/Clip 2');
  await sync(her);
  await sync(him);
  await deleteTimeline(him, 'timelines/Clip 2');
  await sync(him);
  swap(her, TAB, 'at="10"', 'at="12"');
  await renameTimeline(her, 'timelines/Clip 2', 'Kept');
  const asked = await sync(her);
  assert.deepEqual(asked.conflicts.map((c) => [c.name, c.by, c.gone]), [['Kept', 'Bo', 'theirs']]);
  await sync(her, answer(asked, 'mine'));
  await makeMainTimeline(her, 'timelines/Clip 2');
  await deleteTimeline(her, 'timelines/Clip 2');
  await sync(her);
  await sync(him);
  for (const root of [her, him]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name), at(root, 'film.html', 'two')], [['Kept'], 12]);

  /* one deleted here that the other made the main one, and theirs kept: it has its name, and neither is there twice */
  const { ana: cy, bo: di } = await pair();
  await makeMainTimeline(di, 'timelines/Clip 2');
  swap(di, 'film.html', 'at="10"', 'at="14"');
  await sync(di);
  await deleteTimeline(cy, 'timelines/Clip 2');
  await sync(cy, answer(await sync(cy), 'theirs'));
  swap(di, TAB, 'at="10"', 'at="15"');
  assert.ok('sent' in await sync(di), 'nothing to ask');
  await sync(cy);
  for (const root of [cy, di]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name).sort(), at(root, 'film.html', 'b'), at(root, TAB, 'two')], [['Second', 'Whole'], 14, 15]);
});

test('a timeline made the main one by one while the other edits: each edit stays in the timeline it was made in', async () => {
  for (const first of ['swap', 'edit']) {
    const { ana, bo } = await pair();
    await makeMainTimeline(ana, 'timelines/Clip 2');
    swap(bo, 'film.html', 'at="10"', 'at="11"');
    swap(bo, TAB, 'at="10"', 'at="14"');
    const M = 'timelines/Clip 2/.openfilm/markers.json';
    put(bo, M, JSON.stringify([...json(bo, M), { id: 'm2', t: 5, name: 'Bo\'s', color: 'blue' }]));
    for (const root of first === 'swap' ? [ana, bo, ana] : [bo, ana, bo]) assert.ok('sent' in await sync(root), 'nothing to ask');
    for (const root of [ana, bo]) {
      assert.deepEqual((await listTimelines(root)).map((t) => [t.name, t.main]), [['Whole', false], ['Second', true]]);
      assert.deepEqual([at(root, 'film.html', 'b'), at(root, TAB, 'two')], [14, 11]);
      assert.deepEqual(json(root, '.openfilm/markers.json').map((m) => m.name), ['look here', 'Bo\'s']);
      assert.equal(read(root, plays(root, '', 'b')), 'only the second timeline has this');
    }
    /* and one both changed is asked about as the timeline it is, with where to watch each */
    swap(ana, TAB, 'at="11"', 'at="12"');
    swap(bo, TAB, 'at="11"', 'at="13"');
    await makeMainTimeline(bo, 'timelines/Clip 2');
    await sync(ana);
    const asked = await sync(bo);
    assert.deepEqual(asked.conflicts.map(({ name, by, folder, mineFolder }) => [name, by, folder, mineFolder]), [['Whole', 'Ana', 'timelines/Clip 2', '']]);
    await sync(bo, answer(asked, 'mine'));
    await sync(ana);
    assert.equal(at(ana, 'film.html', 'two'), 13);
    assert.deepEqual(files(ana), files(bo));
  }
  /* each keeps the one the other deleted: the one that is kept is the main one, and the other is not back */
  const { ana, bo } = await pair();
  await makeMainTimeline(ana, 'timelines/Clip 2');
  await deleteTimeline(ana, 'timelines/Clip 2');
  await deleteTimeline(bo, 'timelines/Clip 2');
  swap(bo, 'film.html', 'at="10"', 'at="11"');
  await sync(ana);
  await sync(bo, answer(await sync(bo), 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([(await listTimelines(root)).map((t) => [t.name, t.main]), at(root, 'film.html', 'two'), marks(root, '')], [[['Whole', true]], 11, []]);
  /* neither changed anything in the one they kept: no film would be left, so both stay, by their names */
  const { ana: her, bo: him } = await pair();
  await makeMainTimeline(her, 'timelines/Clip 2');
  await deleteTimeline(her, 'timelines/Clip 2');
  await deleteTimeline(him, 'timelines/Clip 2');
  for (const root of [her, him, her]) assert.ok('sent' in await sync(root), 'nothing to ask');
  for (const root of [her, him]) {
    const has = Object.fromEntries((await listTimelines(root)).map((t) => [t.name, t.folder]));
    assert.deepEqual([Object.keys(has).sort(), read(root, plays(root, has.Whole, 'one')), read(root, plays(root, has.Second, 'a'))], [['Second', 'Whole'], 'a shot', 'only the second timeline has this']);
  }
});

test('an OpenFilm that does not know which timeline is in a folder writes their list: the others\' work still meets the right one', async () => {
  const older = (root) => { const { came: _came, ...list } = json(root, '.openfilm/timelines.json'); put(root, '.openfilm/timelines.json', JSON.stringify(list)); };
  /* a new one made there: one the other edits was there before, and is the same */
  const both = await pair();
  await createTimeline(both.ana, { name: 'Teaser' });
  put(both.ana, 'timelines/Teaser/film.html', film(clip('t', 5, '../../assets/shot.mp4')));
  for (const root of [both.ana, both.bo]) await sync(root);
  put(both.bo, 'timelines/Reel/film.html', film(clip('r', 0, '../../assets/shot.mp4')));
  older(both.bo);
  await sync(both.bo);
  swap(both.ana, 'film.html', 'at="10"', 'at="12"');
  await sync(both.ana);
  swap(both.bo, 'timelines/Teaser/film.html', 'at="5"', 'at="6"');
  for (const root of [both.bo, both.ana]) assert.ok('sent' in await sync(root), 'nothing to ask');
  for (const root of [both.ana, both.bo]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name).sort(), at(root, 'timelines/Teaser/film.html', 't')], [['Reel', 'Second', 'Teaser', 'Whole'], 6]);
  /* it was made the main one here, and only named there since; or it was made the main one there */
  for (const where of ['here', 'there']) {
    const { ana, bo } = await pair();
    await makeMainTimeline(ana, 'timelines/Clip 2');
    if (where === 'here') { await sync(ana); await sync(bo); await renameTimeline(ana, 'timelines/Clip 2', 'All of it'); }
    older(ana);
    await sync(ana);
    const [second, whole] = where === 'here' ? ['film.html', TAB] : [TAB, 'film.html'];
    swap(bo, second, 'at="10"', 'at="14"');
    swap(bo, whole, 'at="10"', 'at="11"');
    for (const root of [bo, ana]) assert.ok('sent' in await sync(root), 'nothing to ask');
    for (const root of [ana, bo]) {
      assert.deepEqual((await listTimelines(root)).map((t) => [t.name, t.main]), [[where === 'here' ? 'All of it' : 'Whole', false], ['Second', true]]);
      assert.deepEqual([at(root, 'film.html', 'b'), at(root, TAB, 'two'), marks(root, '')], [14, 11, ['look here']]);
    }
  }
});

test('two versions of one cut, made before a timeline said which it is, are not taken for one another, whatever is renamed, cut again or deleted', async () => {
  const V7 = 'timelines/v7', V8 = 'timelines/v8', cut = (...at) => film(...at.map((t, i) => clip(`take${i}`, t, '../../assets/shot.mp4')));
  const start = () => pair({ more: (root) => { put(root, `${V7}/film.html`, cut(0, 7, 70)); put(root, `${V8}/film.html`, cut(0, 8, 80)); } });
  const told = async (root) => Object.fromEntries((await listTimelines(root)).map((t) => [t.name, at(root, join(t.folder, 'film.html'), 'take2')]));
  /* the name of one goes to the other, which the other person edits */
  let { ana, bo } = await start();
  await renameTimeline(ana, V7, 'v7 old');
  await renameTimeline(ana, V8, 'v7');
  await sync(ana);
  swap(bo, `${V8}/film.html`, 'at="80"', 'at="88"');
  for (const root of [bo, ana]) assert.ok('sent' in await sync(root), 'nothing to ask');
  for (const root of [ana, bo]) assert.deepEqual(await told(root), { Whole: NaN, Second: NaN, 'v7 old': 70, v7: 88 });
  /* both cut again, the second now of a clip the main one had; a new one made in Studio, which says which it is, is none that moved */
  await createTimeline(ana, { name: 'Reel' });
  for (const root of [ana, bo]) await sync(root);
  put(ana, 'film.html', film(clip('new', 0), clip('more', 10)));
  put(ana, TAB, film(clip('one', 0, '../../assets/shot.mp4')));
  swap(bo, TAB, 'at="10"', 'at="11"');
  await sync(bo);
  const recut = await sync(ana);
  assert.deepEqual(recut.conflicts.map((c) => c.name), ['Second']);
  await sync(ana, answer(recut, 'mine'));
  await sync(bo);
  for (const root of [ana, bo]) assert.deepEqual([(await listTimelines(root)).map((t) => [t.name, t.folder]).slice(0, 2), at(root, 'film.html', 'more'), at(root, TAB, 'one')], [[['Whole', ''], ['Second', 'timelines/Clip 2']], 10, 0]);
  /* one deleted, and a new one written with its clips: what the other did to it is asked about, and the new one stays */
  ({ ana, bo } = await start());
  await deleteTimeline(ana, V7);
  put(ana, 'timelines/v9/film.html', cut(0, 9, 90));
  await sync(ana);
  swap(bo, `${V7}/film.html`, 'at="70"', 'at="77"');
  const asked = await sync(bo);
  assert.deepEqual(asked.conflicts.map((c) => [c.name, c.gone]), [['v7', 'theirs']]);
  await sync(bo, answer(asked, 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual(await told(root), { Whole: NaN, Second: NaN, v7: 77, v8: 80, v9: 90 });
  /* a shorter main one, and the longer kept by hand as another: what the other did to it is of the main one, also with a new one made in Studio, which says which it is */
  ({ ana, bo } = await start());
  await createTimeline(ana, { name: 'Reel' });
  for (const root of [ana, bo]) await sync(root);
  put(ana, 'timelines/Old/film.html', film(clip('one', 0, '../../assets/shot.mp4'), clip('two', 10, '../../assets/shot.mp4')));
  put(ana, 'film.html', film(clip('two', 5)));
  await sync(ana);
  swap(bo, 'film.html', 'at="10"', 'at="11"');
  const older = await sync(bo);
  assert.deepEqual(older.conflicts.map((c) => c.name), ['Whole']);
  await sync(bo, answer(older, 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([at(root, 'film.html', 'two'), at(root, 'timelines/Old/film.html', 'two'), (await listTimelines(root)).length], [11, 10, 6]);
  /* both write one of a name by hand, and one or both make theirs the main one: two timelines, whoever syncs first */
  for (const first of ['maker', 'other', 'both']) {
    ({ ana, bo } = await start());
    put(ana, 'timelines/v9/film.html', cut(0, 9, 90));
    put(bo, 'timelines/v9/film.html', cut(0, 9, 95));
    await makeMainTimeline(ana, 'timelines/v9');
    if (first === 'both') await makeMainTimeline(bo, 'timelines/v9');
    for (const root of first === 'other' ? [bo, ana, bo, ana] : [ana, bo, ana, bo]) assert.ok('sent' in await sync(root), 'nothing to ask');
    for (const root of [ana, bo]) {
      const all = await listTimelines(root), { came } = json(root, '.openfilm/timelines.json');
      assert.deepEqual(all.filter((t) => t.name.startsWith('v9')).map((t) => at(root, join(t.folder, 'film.html'), 'take2')).sort(), [90, 95]);
      assert.deepEqual([all.length, at(root, 'film.html', 'take2'), new Set(Object.values(came)).size], [6, 90, Object.keys(came).length]);
    }
  }
  /* both put a copy of one aside under one name, and one of them goes on with the older, renamed: what the other did to that is asked about */
  ({ ana, bo } = await start());
  await createTimeline(bo, { name: 'v9', from: V7 });
  await sync(bo);
  await createTimeline(ana, { name: 'v9', from: V8 });
  put(ana, `${V8}/film.html`, film(clip('take1', 0, '../../assets/shot.mp4'), clip('take2', 72, '../../assets/shot.mp4')));
  await renameTimeline(ana, V8, 'Final');
  await sync(ana);
  swap(bo, `${V8}/film.html`, 'at="80"', 'at="99"');
  const final = await sync(bo);
  assert.deepEqual(final.conflicts?.map((c) => c.name), ['Final']);
  await sync(bo, answer(final, 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([(await told(root)).Final, (await told(root))['v9 (Ana)']], [99, 80]);
  /* a short new one with a clip of the main one, which was deleted when another was made that: it is new */
  ({ ana, bo } = await start());
  await makeMainTimeline(ana, V8);
  await deleteTimeline(ana, V8);
  await createTimeline(ana, { name: 'Teaser' });
  put(ana, 'timelines/Teaser/film.html', film(clip('one', 0, '../../assets/shot.mp4'), clip('take2', 5, '../../assets/shot.mp4')));
  await sync(ana);
  swap(bo, 'film.html', 'at="10"', 'at="11"');
  const main = await sync(bo);
  assert.deepEqual(main.conflicts.map((c) => [c.name, c.gone]), [['Whole', 'theirs']]);
  await sync(bo, answer(main, 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual(await told(root), { Whole: NaN, Second: NaN, v7: 70, v8: 80, Teaser: 5 });
  /* one deleted, and a short new one with a clip of it made the main one: it is not what became of that */
  ({ ana, bo } = await start());
  await deleteTimeline(ana, V7);
  put(ana, 'timelines/v9/film.html', film(clip('take1', 0, '../../assets/shot.mp4'), clip('take2', 90, '../../assets/shot.mp4'), clip('n1', 5, '../../assets/shot.mp4'), clip('n2', 6, '../../assets/shot.mp4')));
  await makeMainTimeline(ana, 'timelines/v9');
  await sync(ana);
  swap(bo, `${V7}/film.html`, 'at="70"', 'at="77"');
  const again = await sync(bo);
  assert.deepEqual(again.conflicts.map((c) => [c.name, c.gone]), [['v7', 'theirs']]);
  await sync(bo, answer(again, 'mine'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual(await told(root), { Whole: NaN, Second: NaN, v7: 77, v8: 80, v9: 90 });
});

const TITLE = 'assets/title/index.html';
const withTitle = (root) => {
  put(root, TITLE, '<!doctype html><script src="motion.js"></script><h1>Title</h1><img src="photo.png">');
  put(root, 'assets/title/motion.js', 'window.film = { from: "../data/names.json" };');
  put(root, 'assets/data/names.json', '["Ana"]');
  put(root, 'assets/title/photo.png', 'the photo');
  put(root, 'film.html', film(clip('one', 0), clip('two', 10), page('g', 14, TITLE)));
};

test('a graphic one takes out of a timeline and the other puts in another has all it loads, for both', async () => {
  const { ana, bo } = await pair({ more: withTitle });
  put(ana, 'film.html', film(clip('one', 0), clip('two', 10)));
  for (const dir of ['title', 'data']) rmSync(join(ana, 'assets', dir), { recursive: true });
  put(bo, TAB, film(clip('a', 0, '../../assets/tab.mp4'), page('g2', 5, `../../${TITLE}`)));
  await sync(ana);
  await sync(bo);
  await sync(ana);
  for (const root of [ana, bo]) for (const path of [TITLE, 'assets/title/motion.js', 'assets/title/photo.png', 'assets/data/names.json']) assert.ok(existsSync(join(root, path)), path);
  assert.deepEqual([(await status(ana)).changes, (await status(bo)).changes], [null, null]);
});

test('a timeline kept is all of it as that person had it: its graphics and what they load, never half of each', async () => {
  for (const keep of ['mine', 'theirs']) {
    const { ana, bo } = await pair({ more: withTitle });
    swap(ana, TITLE, '<h1>Title', '<h1>Ana\'s title');
    swap(ana, 'film.html', 'at="10"', 'at="12"');
    swap(bo, 'film.html', 'at="10"', 'at="11"');
    swap(bo, 'assets/data/names.json', 'Ana', 'Bo');
    const was = files(bo);
    await sync(ana);
    const asked = await sync(bo);
    assert.deepEqual(asked.conflicts.map((c) => c.name), ['Whole']);
    await sync(bo, answer(asked, keep));
    if (keep === 'mine') assert.deepEqual(files(bo), was); else assert.deepEqual(files(bo), files(ana));
  }
});

test('a file the film plays that went from its folder by accident goes from nobody else\'s: it is said, and can be put back', async () => {
  const { ana, bo } = await pair({ more: withTitle });
  rmSync(join(ana, 'assets/shot.mp4'));
  rmSync(join(ana, 'assets/title/photo.png'));
  const gone = async () => { const e = await sync(ana).then(() => null, (x) => x); assert.equal(e?.code, 'files-gone', e?.stack); return e.extra; };
  assert.deepEqual((await gone()).files.sort(), ['assets/shot.mp4', 'assets/title/photo.png']);
  /* saved so by hand before, too */
  await saveVersion(ana);
  const { files: paths, from } = await gone();
  await restoreFiles(ana, from, paths);
  assert.deepEqual((await sync(ana)).got, 0);
  await sync(bo);
  assert.deepEqual([read(bo, 'assets/shot.mp4'), read(bo, 'assets/title/photo.png')], ['a shot', 'the photo']);
  /* one the film plays no more may go */
  swap(ana, 'film.html', 'at="14"', 'at="15"');
  put(ana, 'film.html', read(ana, 'film.html').replaceAll('assets/shot.mp4', 'assets/cover.mp4'));
  rmSync(join(ana, 'assets/shot.mp4'));
  assert.equal((await sync(ana)).sent, 1);
});

test('one timeline changed by both is asked about with nothing touched, never joined inside; the one not kept is a version', async () => {
  const { ana, bo } = await pair();
  /* git by itself would join these two: they are far apart in the file, and the second would start at the wrong time */
  swap(ana, 'film.html', 'id="one"', 'id="one" volume="0.5"');
  swap(bo, 'film.html', 'at="10"', 'at="11"');
  await sync(ana);
  const was = files(bo);
  const asked = await sync(bo);
  assert.deepEqual(asked.conflicts.map(({ key, name, by, files: f }) => [key, name, by, f.map((x) => x.path)]), [['', 'Whole', 'Ana', ['film.html']]]);
  assert.deepEqual(files(bo), was, 'the folder is as it was');
  assert.deepEqual([asked.mine, asked.theirs].map((v) => /volume="0.5"/.test(git(bo, 'show', `${v}:film.html`))), [false, true], 'each can be watched before one is kept');
  assert.equal(asked.conflicts[0].folder, '');
  await sync(bo, { choices: asked.conflicts[0].files.map((f) => ({ ...f, keep: 'theirs' })) });
  assert.deepEqual([at(bo, 'film.html', 'two'), /volume="0.5"/.test(read(bo, 'film.html'))], [10, true]);
  const kept = (await log(bo)).versions.filter((v) => v.kind === 'sync' && !v.by);
  assert.ok(kept.some((v) => git(bo, 'show', `${v.commit}:film.html`).includes('at="11"')), 'Bo\'s own is there to go back to');
  await sync(ana);
  assert.deepEqual(files(ana), files(bo));
});

test('an answer is of the two that were asked about: one changed since is asked again', async () => {
  const { ana, bo } = await pair();
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  swap(bo, 'film.html', 'at="10"', 'at="11"');
  await sync(ana);
  const { conflicts } = await sync(bo);
  swap(ana, 'film.html', 'at="12"', 'at="13"');
  await sync(ana);
  const again = await sync(bo, { choices: conflicts[0].files.map((f) => ({ ...f, keep: 'mine' })) });
  assert.equal(again.conflicts.length, 1);
  assert.equal(at(bo, 'film.html', 'two'), 11);
});

test('a timeline deleted by one and changed by the other is asked about; one only deleted goes', async () => {
  const { ana, bo } = await pair();
  put(ana, 'timelines/Third/film.html', film(clip('x', 0, '../../assets/shot.mp4')));
  await sync(ana);
  await sync(bo);
  await deleteTimeline(ana, 'timelines/Clip 2');
  await deleteTimeline(ana, 'timelines/Third');
  swap(bo, TAB, 'at="10"', 'at="15"');
  await sync(ana);
  const { conflicts } = await sync(bo);
  assert.deepEqual(conflicts.map((c) => [c.key, c.gone]), [['timelines/Clip 2', 'theirs']]);
  await sync(bo, { choices: conflicts[0].files.map((f) => ({ ...f, keep: 'mine' })) });
  assert.equal(at(bo, TAB, 'b'), 15);
  assert.deepEqual((await listTimelines(bo)).map((t) => t.name), ['Whole', 'Second']);
  assert.equal(read(bo, 'assets/tab.mp4'), 'only the second timeline has this', 'what it plays is there still');
});

test('markers, names of timelines and what the film is posted with, both changed, are joined, not asked about', async () => {
  const { ana, bo } = await pair();
  const M = 'timelines/Clip 2/.openfilm/markers.json', I = '.openfilm/timelines.json';
  put(ana, M, JSON.stringify([...json(ana, M), { id: 'm2', t: 5, name: 'Ana\'s', color: 'blue' }]));
  put(bo, M, JSON.stringify([...json(bo, M), { id: 'm2', t: 6, name: 'Bo\'s', color: 'blue' }]));
  put(ana, 'timelines/Teaser/film.html', film(clip('t', 0, '../../assets/shot.mp4')));
  put(ana, I, JSON.stringify({ main: 'Whole', names: { 'timelines/Clip 2': 'Second', 'timelines/Teaser': 'Teaser' }, order: ['', 'timelines/Clip 2', 'timelines/Teaser'] }));
  put(bo, I, JSON.stringify({ main: 'Whole', names: { 'timelines/Clip 2': 'The storm' }, order: ['timelines/Clip 2', ''] }));
  const S = '.openfilm/social.json';
  await writeSocial(ana, { titles: ['A title'] });
  await writeSocial(bo, { description: 'Some words' });
  await sync(ana);
  await sync(bo);
  assert.deepEqual(json(bo, S), { titles: ['A title'], description: 'Some words' });
  assert.deepEqual(json(bo, M).map((m) => m.name).sort(), ['Ana\'s', 'Bo\'s', 'look here']);
  assert.deepEqual(json(bo, I).names, { 'timelines/Clip 2': 'The storm', 'timelines/Teaser': 'Teaser' });
  assert.deepEqual(json(bo, I).order, ['timelines/Clip 2', '', 'timelines/Teaser']);
  /* each wrote a title and other words: none are lost */
  await sync(ana);
  await writeSocial(ana, { titles: ['A title', 'Ana\'s title'], description: 'Some words, and Ana\'s' });
  await writeSocial(bo, { titles: ['A title', 'Bo\'s title'], description: 'Bo\'s own words' });
  await sync(ana);
  await sync(bo);
  const { titles, description } = json(bo, S);
  assert.deepEqual([titles.sort(), description.split('\n\n').sort()], [['A title', 'Ana\'s title', 'Bo\'s title'], ['Bo\'s own words', 'Some words, and Ana\'s']]);
  /* markers added to a timeline the other deleted are a reason to ask, and come back with it, not on their own */
  put(bo, M, JSON.stringify([...json(bo, M), { id: 'm9', t: 9, name: 'late', color: 'red' }]));
  await sync(ana);
  await deleteTimeline(ana, 'timelines/Clip 2');
  await sync(ana);
  const asked = await sync(bo);
  assert.deepEqual(asked.conflicts.map((c) => [c.name, c.gone]), [['The storm', 'theirs']]);
  await sync(bo, answer(asked, 'theirs'));
  assert.ok(!existsSync(join(bo, M)));
  /* also its very first ones, and again after that sync was taken back and the other went on */
  const first = 'timelines/Teaser/.openfilm/markers.json';
  put(bo, first, JSON.stringify([{ id: 'm1', t: 1, name: 'first', color: 'red' }]));
  await sync(ana);
  await deleteTimeline(ana, 'timelines/Teaser');
  await sync(ana);
  await sync(bo, answer(await sync(bo), 'theirs'));
  await undoSync(bo);
  await sync(ana);
  swap(ana, 'film.html', 'at="0"', 'at="1"');
  await sync(ana);
  const again = await sync(bo);
  assert.deepEqual(again.conflicts?.map((c) => [c.name, c.gone]), [['Teaser', 'theirs']]);
  await sync(bo, answer(again, 'mine'));
  assert.deepEqual(marks(bo, 'timelines/Teaser'), ['first']);
  /* so do those nobody touched, when a compound clip of the deleted one is played in another timeline */
  const reused = await pair({ more: (root) => {
    for (const name of ['compound', 'unused']) put(root, `timelines/Clip 2/parts/${name}/film.html`, film(clip('in', 0, '../../../../assets/shot.mp4')));
    put(root, 'timelines/Teaser/film.html', film(page('t', 0, '../Clip 2/parts/compound/film.html')));
  } });
  await deleteTimeline(reused.ana, 'timelines/Clip 2');
  await sync(reused.ana);
  swap(reused.bo, TAB, 'at="10"', 'at="14"');
  await sync(reused.bo, answer(await sync(reused.bo), 'mine'));
  await sync(reused.ana);
  for (const root of [reused.ana, reused.bo]) assert.deepEqual([at(root, TAB, 'b'), marks(root, 'timelines/Clip 2')], [14, ['look here']]);
});

test('what the person changed in Studio before does not come back over the other\'s newer work, in any timeline or cover', async () => {
  const { ana, bo } = await pair();
  const hooks = async (name, root) => { for (const h of await historyHooks()) await h[name]?.(root, null); };
  const told = await historyHooks();
  const studioSync = () => sync(ana, { settle: () => hooks('settle', ana), replacing: () => { for (const h of told) h.replaced?.(ana, null); } });
  const tab = join(ana, 'timelines/Clip 2');
  await editProjectFilm(ana, null, [{ op: 'move', clip: 'two', at: 11 }]);
  await editProjectFilm(tab, null, [{ op: 'move', clip: 'b', at: 11 }]);
  await editProjectFilm(join(ana, 'covers/Wide'), null, [{ op: 'move', clip: 'c', at: 1 }]);
  await studioSync();
  await sync(bo);
  swap(bo, 'film.html', 'at="11"', 'at="20"');
  swap(bo, TAB, 'at="11"', 'at="21"');
  swap(bo, COVER, 'at="1"', 'at="2"');
  await sync(bo);
  await studioSync();
  await settleProjectFilm(ana);
  await settleProjectFilm(tab);
  await settleProjectFilm(join(ana, 'covers/Wide'));
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b'), at(ana, COVER, 'c')], [20, 21, 2]);
});

test('a sync taken back is the film as it was, unsaved work too; the next brings theirs again and undoes nobody\'s', async () => {
  const { ana, bo } = await pair();
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  await sync(ana);
  swap(bo, TAB, 'at="10"', 'at="14"');
  const was = files(bo);
  await sync(bo);
  assert.equal((await sharingStatus(bo)).undo, true);
  /* not once the person went on: that would go with it */
  swap(bo, TAB, 'at="14"', 'at="15"');
  /* what it was before is one of the person's own versions, and is named to be gone back to */
  await assert.rejects(undoSync(bo), (e) => code('since')(e) && assert.ok(e.extra.from) === undefined);
  const own = await undoSync(bo).then(() => null, (e) => e.extra.from), before = (await log(bo)).versions.find((v) => v.commit === own);
  assert.deepEqual([before.kind, before.by, at(bo, 'film.html', 'two')], ['sync', undefined, 12]);
  assert.match(git(bo, 'show', `${own}:film.html`), /id="two"[^>]*at="10"/);
  swap(bo, TAB, 'at="15"', 'at="14"');
  await undoSync(bo);
  assert.deepEqual(files(bo), was);
  swap(bo, TAB, 'at="14"', 'at="16"');
  await sync(bo);
  await sync(ana);
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [12, 16]);

  /* theirs taken in, ours not sent (the connection went), then taken back */
  swap(ana, 'film.html', 'at="12"', 'at="13"');
  await sync(ana);
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await assert.rejects(sync(bo, { place: placeWith(() => ({ send: async () => { throw offline(); } })) }), code('offline'));
  assert.equal(at(bo, 'film.html', 'two'), 13);
  await undoSync(bo);
  assert.equal(at(bo, 'film.html', 'two'), 12);
  swap(bo, TAB, 'at="16"', 'at="18"');
  await sync(bo);
  await sync(ana);
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [13, 18]);
  assert.deepEqual(files(ana), files(bo));

  /* a timeline that sync sent, which both went on with: it is one still */
  await createTimeline(bo, { name: 'Teaser' });
  put(bo, 'timelines/Teaser/film.html', film(clip('t', 0, '../../assets/tab.mp4'), clip('u', 10, '../../assets/tab.mp4')));
  swap(ana, TAB, 'at="18"', 'at="19"');
  await sync(ana);
  await sync(bo);
  await undoSync(bo);
  await sync(ana);
  swap(ana, 'timelines/Teaser/film.html', 'at="10"', 'at="12"');
  await sync(ana);
  await makeMainTimeline(bo, 'timelines/Teaser');
  await sync(bo);
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name).sort(), at(root, 'film.html', 'u'), at(root, TAB, 'b')], [['Second', 'Teaser', 'Whole'], 12, 19]);
});

test('a choice taken back is asked anew, whatever was chosen, also once more has come', async () => {
  for (const more of [false, true]) {
    const { ana, bo } = await pair();
    swap(ana, 'film.html', 'at="10"', 'at="12"');
    swap(bo, 'film.html', 'at="10"', 'at="11"');
    await sync(ana);
    for (const keep of more ? ['theirs'] : ['theirs', 'mine', 'theirs']) {
      await sync(bo, answer(await sync(bo), keep));
      assert.equal(at(bo, 'film.html', 'two'), keep === 'mine' ? 11 : 12);
      await undoSync(bo);
      assert.equal(at(bo, 'film.html', 'two'), 11);
    }
    if (more) {
      await sync(ana);
      swap(ana, TAB, 'at="10"', 'at="15"');
      await sync(ana);
    }
    const asked = await sync(bo);
    assert.deepEqual(asked.conflicts.map((c) => [c.name, c.by]), [['Whole', 'Ana']]);
    await sync(bo, answer(asked, 'mine'));
    await sync(ana);
    assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [11, more ? 15 : 10]);
    assert.deepEqual(files(ana), files(bo));
  }
});

test('a sync taken back, and the other went on from it: what is kept then is kept, and what they deleted is asked about', async () => {
  const { ana, bo } = await pair();
  swap(ana, TAB, 'at="10"', 'at="12"');
  await sync(ana);
  swap(bo, TAB, 'at="10"', 'at="14"');
  await sync(bo, answer(await sync(bo), 'mine'));
  await undoSync(bo);
  swap(ana, TAB, 'at="12"', 'at="13"');
  await sync(ana, answer(await sync(ana), 'mine'));
  const asked = await sync(bo);
  assert.deepEqual(asked.conflicts.map((c) => c.name), ['Second']);
  await sync(bo, answer(asked, 'mine'));
  assert.equal(at(bo, TAB, 'b'), 14);
  await sync(ana);
  assert.deepEqual(files(ana), files(bo));
  /* one deleted it, the other kept hers, took that back, and has nothing new in it any more: his is not back by itself */
  await deleteTimeline(bo, 'timelines/Clip 2');
  await sync(bo);
  swap(ana, TAB, 'at="14"', 'at="15"');
  await sync(ana, answer(await sync(ana), 'mine'));
  await undoSync(ana);
  swap(ana, TAB, 'at="15"', 'at="14"');
  await sync(bo);
  swap(bo, TAB, 'at="15"', 'at="50"');
  await sync(bo);
  const again = await sync(ana);
  assert.deepEqual(again.conflicts?.map((c) => c.name), ['Second']);
  await sync(ana, answer(again, 'theirs'));
  assert.equal(at(ana, TAB, 'b'), 50);
});

test('a timeline kept deleted, that taken back, and theirs kept in the end: it is there once', async () => {
  const { ana, bo } = await pair();
  swap(ana, TAB, 'at="10"', 'at="12"');
  await sync(ana);
  await deleteTimeline(bo, 'timelines/Clip 2');
  await sync(bo, answer(await sync(bo), 'mine'));
  await undoSync(bo);
  swap(ana, TAB, 'at="12"', 'at="13"');
  await sync(ana, answer(await sync(ana), 'mine'));
  await sync(bo, answer(await sync(bo), 'theirs'));
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([(await listTimelines(root)).map((t) => t.name), at(root, TAB, 'b')], [['Whole', 'Second'], 13]);
});

test('an older version made the newest takes everyone back only when that is meant', async () => {
  const { ana, bo } = await pair();
  const first = (await log(ana)).versions[0].commit;
  swap(bo, 'film.html', 'at="10"', 'at="12"');
  await sync(bo);
  await sync(ana);
  await checkoutVersion(ana, first);
  await assert.rejects(sync(ana), code('older'));
  swap(ana, TAB, 'at="10"', 'at="17"');
  await saveVersion(ana);
  swap(bo, 'film.html', 'id="one"', 'id="one" volume="0.5"');
  await sync(bo);
  const asked = await sync(ana);
  assert.deepEqual(asked.parts, ['Whole', 'Second']);
  assert.equal(at(ana, 'film.html', 'two'), 10, 'nothing touched');
  const { conflicts } = await sync(ana, { back: asked.back });
  assert.deepEqual(conflicts.map((c) => c.name), ['Whole']);
  /* the others are told who took them back, and in what, before they get it and after */
  await sync(ana, { back: asked.back, ...answer({ conflicts }, 'mine') });
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [10, 17]);
  const back = [{ by: 'Ana', parts: ['Whole', 'Second'] }];
  assert.deepEqual((await sharingStatus(bo, { look: true })).takenBack, back);
  assert.deepEqual((await sync(bo)).takenBack, back);
  assert.deepEqual(files(bo), files(ana));
  assert.deepEqual((await sharingStatus(bo, { look: true })).takenBack, []);
});

test('gone back and changed something: that can go on the newest instead, and nobody loses anything', async () => {
  const { ana, bo } = await pair();
  const first = (await log(ana)).versions[0].commit;
  swap(bo, 'film.html', 'at="10"', 'at="12"');
  await sync(bo);
  await sync(ana);
  await checkoutVersion(ana, first);
  swap(ana, TAB, 'at="10"', 'at="17"');
  await saveVersion(ana);
  const asked = await sync(ana);
  assert.equal((await sync(ana, { forward: asked.back })).sent, 1);
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [12, 17]);
  assert.deepEqual((await sync(bo)).takenBack ?? [], []);
  assert.deepEqual(files(bo), files(ana));
  assert.deepEqual(await sync(ana), { sent: 0, got: 0, before: null });
});

test('a Mac without Apple\'s developer tools: its stand-in for git is told from git, before anything is shared', { skip: process.platform === 'win32' && 'a shell script' }, async () => {
  const { ana } = await pair(), bin = mkdtempSync(join(tmpdir(), 'of-sync-bin-')), path = process.env.PATH;
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try {
    await assert.rejects(addressFor('My film'), code('git'));
    await assert.rejects(sync(ana), code('git'));
  } finally { process.env.PATH = path; }
});

test('a file under a name of theirs that no version holds is kept before theirs is put there', async () => {
  const { ana, bo } = await pair();
  put(ana, 'assets/extra.mp4', 'Ana\'s take');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/extra.mp4');
  await sync(ana);
  put(bo, 'assets/extra.mp4', 'Bo\'s own, in no film yet');
  await sync(bo);
  assert.equal(read(bo, 'assets/extra.mp4'), 'Ana\'s take');
  await undoSync(bo);
  assert.equal(read(bo, 'assets/extra.mp4'), 'Bo\'s own, in no film yet');
});

test('another film, a shared film written over, and one that is gone are said, with nothing touched', async () => {
  const { dir, hub, ana, bo, footage } = await pair();
  const other = join(dir, 'other');
  put(other, '.openfilm/id', 'x');
  put(other, 'film.html', film(clip('z', 0)));
  await shareAt(other, { url: hub, name: 'Cy', footage });
  await assert.rejects(sync(other), code('unrelated'));
  assert.equal(at(other, 'film.html', 'z'), 0);
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  await sync(ana);
  await sync(bo);
  const was = files(bo);
  execFileSync('git', ['--git-dir', hub, 'update-ref', 'refs/heads/openfilm', git(bo, 'rev-parse', 'main~1')]);
  await assert.rejects(sync(bo), code('rewritten'));
  execFileSync('git', ['--git-dir', hub, 'update-ref', '-d', 'refs/heads/openfilm']);
  await assert.rejects(sync(bo), code('gone'));
  assert.deepEqual(files(bo), was);
});

test('a shared film brings no settings of other programs, and settings slipped into a history run nothing', { skip: process.platform === 'win32' && 'a shell script' }, async () => {
  const { dir, hub, bo } = await pair();
  const other = join(dir, 'other'), ran = join(dir, 'ran'), run = join(dir, 'run.sh');
  execFileSync('git', ['clone', '-q', '-b', 'openfilm', hub, other]);
  const theirs = ['.claude/settings.json', '.mcp.json', '.vscode/tasks.json', '.envrc', 'timelines/Clip 2/.openfilm/history/config'];
  for (const path of [...theirs, 'notes.md']) put(other, path, '{}');
  const as = ['-C', other, '-c', 'user.name=x', '-c', 'user.email=x@example.com'];
  execFileSync('git', [...as, 'add', '-A', '-f']);
  execFileSync('git', [...as, 'commit', '-qm', 'x']);
  execFileSync('git', [...as, 'push', '-q']);
  await sync(bo);
  assert.ok(existsSync(join(bo, 'notes.md')));
  assert.deepEqual(theirs.filter((path) => existsSync(join(bo, path))), []);
  writeFileSync(run, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  const config = join(bo, '.openfilm/history/config');
  writeFileSync(config, `${readFileSync(config, 'utf8')}[core]\n\tsshCommand = ${run}\n[url "ssh://nowhere/"]\n\tinsteadOf = ${dir}/\n`);
  await assert.rejects(sharingStatus(bo, { look: true }), code('git-failed'));
  assert.ok(!existsSync(ran));
});

/* ── things going wrong ──────────────────────────────────────────────────── */

/** The place as it is, but for what `over` says of its media. */
const placeWith = (over) => async (url, o) => { const place = await placeOf(url, o); return { ...place, shelf: { ...place.shelf, ...over(place.shelf) } }; };
const offline = () => Object.assign(new Error('gone'), { code: 'offline' });

test('the connection lost while media comes, or goes: the film is as it was, and the next sync ends it', async () => {
  const { ana, bo } = await pair();
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await assert.rejects(sync(bo, { place: placeWith(() => ({ send: async () => { throw offline(); } })) }), code('offline'));
  assert.equal((await sharingStatus(ana, { look: true })).get, 0, 'no version that lacks its media was sent');
  await sync(bo);
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  const was = files(ana);
  await assert.rejects(sync(ana, { place: placeWith(() => ({ get: async (_, to) => { writeFileSync(to, 'Bo br'); throw offline(); } })) }), code('offline'));
  assert.deepEqual(files(ana), was);
  await sync(ana);
  await sync(bo);
  assert.deepEqual(files(ana), files(bo));
  assert.deepEqual([at(bo, 'film.html', 'two'), read(ana, 'assets/new.mp4')], [12, 'Bo brought this']);
  assert.deepEqual(readdirSync(join(ana, '.openfilm/history/media')).filter((n) => n.startsWith('incoming')), []);
});

test('media damaged or missing where it is shared never reaches the film', async () => {
  const { ana, bo, footage } = await pair();
  put(ana, 'assets/new.mp4', 'Ana brought this');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/new.mp4');
  await sync(ana);
  const was = files(bo), shelf = join(footage, 'OpenFilm media', 'hub');
  const its = readdirSync(shelf).find((n) => readFileSync(join(shelf, n), 'utf8') === 'Ana brought this');
  writeFileSync(join(shelf, its), 'Ana brought thiS');
  const waits = (want) => (e) => code(want)(e) && assert.deepEqual(e.extra.files, ['assets/new.mp4']) === undefined;
  await assert.rejects(sync(bo), waits('damaged-media'));
  /* it stays under its name: a disk kept in a cloud may only not have brought all of it yet */
  assert.equal(readFileSync(join(shelf, its), 'utf8'), 'Ana brought thiS');
  await assert.rejects(sync(bo), waits('damaged-media'));
  /* still on its way there */
  writeFileSync(join(shelf, its), 'Ana br');
  await assert.rejects(sync(bo), waits('missing-media'));
  assert.deepEqual(files(bo), was);
  assert.equal((await status(bo)).changes, null);
  writeFileSync(join(shelf, its), 'Ana brought thiS');
  /* whoever has it sends it again, with nothing new of their own */
  await sync(ana);
  assert.deepEqual(readdirSync(shelf).filter((n) => !/^[0-9a-f]{64}$/.test(n)), []);
  await sync(bo);
  assert.equal(read(bo, 'assets/new.mp4'), 'Ana brought this');
});

test('the repository has the edits alone: no video, sound or picture is ever in it', async () => {
  const { dir, hub, ana, bo, footage } = await pair();
  put(bo, 'assets/new.mp4', 'Bo brought this');
  /* short clips of kinds not known by their names */
  put(bo, 'assets/rare.mxf', 'MXF\0 a short clip');
  put(bo, 'assets/noname', 'RIFF\0 a sound');
  put(bo, TAB, film(clip('a', 0, '../../assets/new.mp4'), clip('b', 10, '../../assets/rare.mxf'), clip('c', 20, '../../assets/noname')));
  await sync(bo);
  const ids = execFileSync('git', ['--git-dir', hub, 'rev-list', '--objects', '--all'], { encoding: 'utf8' }).trim().split('\n').map((l) => l.slice(0, 40));
  const all = execFileSync('git', ['--git-dir', hub, 'cat-file', '--batch'], { input: `${ids.join('\n')}\n`, encoding: 'latin1' });
  assert.match(all, /<video id="two"/);
  for (const media of ['a shot', 'only the cover has this', 'only the second timeline has this', 'Bo brought this', 'MXF\0 a short clip', 'RIFF\0 a sound']) {
    assert.ok(!all.includes(media), media);
    assert.ok(readdirSync(join(footage, 'OpenFilm media', 'hub')).some((n) => read(footage, `OpenFilm media/hub/${n}`) === media), media);
  }
  await sync(ana);
  assert.deepEqual(files(ana), files(bo));

  /* a film an earlier Studio saved, that kept such a clip with the edits: that version stays here, and the film as it is goes */
  const cy = join(dir, 'cy'), hub2 = join(dir, 'hub2.git');
  execFileSync('git', ['init', '-q', '--bare', hub2]);
  put(cy, 'film.html', film(clip('one', 0, 'assets/rare.mxf')));
  put(cy, 'assets/rare.mxf', 'MXF\0 a short clip');
  mkdirSync(join(cy, '.openfilm'));
  await saveVersion(cy);
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index'), GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' };
  const of = (...args) => execFileSync('git', ['--git-dir', join(cy, '.openfilm/history'), ...args], { env, encoding: 'utf8' }).trim();
  const earlier = (...more) => {
    of('read-tree', 'main');
    of('update-index', '--cacheinfo', `100644,${of('hash-object', '-w', join(cy, 'assets/rare.mxf'))},assets/rare.mxf`);
    of('update-ref', 'refs/heads/main', of('commit-tree', of('write-tree'), '-m', 'Saved\n\nOpenfilm-Version: saved', ...more));
  };
  earlier();
  const had = (await log(cy)).versions[0].commit;
  await shareAt(cy, { url: hub2, name: 'Cy', footage });
  assert.equal((await sync(cy)).sent, 1);
  assert.ok(!execFileSync('git', ['--git-dir', hub2, 'cat-file', '--batch-all-objects', '--batch'], { encoding: 'latin1' }).includes('a short clip'));
  assert.ok((await log(cy)).versions.some((v) => v.commit === had), 'that version is there still');
  assert.equal((await status(cy)).changes, null);
  /* and once more, with others in it by now: it goes on from what is shared, and takes nobody back */
  const di = join(dir, 'di');
  mkdirSync(join(di, '.openfilm'), { recursive: true });
  await openShared(di, { url: hub2, name: 'Di', footage });
  put(cy, 'film.html', film(clip('one', 0, 'assets/rare.mxf'), clip('two', 10, 'assets/rare.mxf')));
  await saveVersion(cy);
  earlier('-p', 'main');
  assert.deepEqual(await sync(cy).then(({ sent, back }) => [sent, back]), [1, undefined]);
  assert.deepEqual(await sync(di).then(({ got, back }) => [got, back, at(di, 'film.html', 'two')]), [1, undefined, 10]);
});

test('the shared disk not there: edits go and come all the same, new footage waits for it, and nothing is made in its place', async () => {
  const { ana, bo, footage } = await pair();
  renameSync(footage, `${footage}-away`);
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  assert.equal((await sync(ana)).sent, 1);
  assert.equal((await sync(bo)).got, 1);
  assert.equal(at(bo, 'film.html', 'two'), 12);
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await assert.rejects(sync(bo), code('footage-away'));
  assert.ok(!existsSync(footage));
  assert.equal((await sharingStatus(ana, { look: true })).get, 0, 'no version that lacks its media was sent');
  /* a folder with none of the film's footage is not it, unless the person says so */
  mkdirSync(`${footage}-other`);
  await assert.rejects(footageAt(bo, `${footage}-other`), code('footage-other'));
  await footageAt(bo, `${footage}-other`, { anyway: true });
  /* there again, under another name on this computer */
  await footageAt(bo, `${footage}-away`);
  assert.equal((await sync(bo)).sent, 1);
  await assert.rejects(sync(ana), code('footage-away'));
  renameSync(`${footage}-away`, footage);
  await sync(ana);
  assert.equal(read(ana, 'assets/new.mp4'), 'Bo brought this');
});

test('footage linked from the shared folder is the same file for both, never copied; from elsewhere it is refused, and said where a computer has it not', { skip: process.platform === 'win32' && 'links need rights there' }, async (t) => {
  const { dir, ana, bo, footage } = await pair(), own = { ...disk };
  t.after(() => Object.assign(disk, own));
  const raw = join(footage, 'raw'), away = join(dir, 'other disk'), inodes = new Set();
  for (const at of [raw, away]) mkdirSync(at);
  Object.assign(disk, { big: 1000, apart: (st) => inodes.has(st.ino) });
  const shoot = (path, body) => { writeFileSync(path, body.repeat(2000)); inodes.add(statSync(path, { bigint: true }).ino); };
  shoot(join(raw, 'day1.mov'), '1');
  shoot(join(raw, 'day2.mov'), '2');
  shoot(join(away, 'day3.mov'), '3');
  const shelf = () => readdirSync(join(footage, 'OpenFilm media', 'hub')).length, had = shelf();
  const use = (root, path, day, from) => { symlinkSync(join(from, day), join(root, 'assets', day)); swap(root, path, /assets\/\w+\.\w+/.exec(read(root, path))[0], `assets/${day}`); };
  const size = await sizeToSend(ana);
  /* each brings one in at the same time */
  use(ana, 'film.html', 'day1.mov', raw);
  use(bo, TAB, 'day2.mov', raw);
  assert.ok(Math.abs(await sizeToSend(ana) - size) < 100, 'what is linked is not copied');
  await sync(ana);
  await sync(bo);
  await sync(ana);
  for (const root of [ana, bo]) for (const day of ['day1.mov', 'day2.mov']) {
    assert.ok(lstatSync(join(root, 'assets', day)).isSymbolicLink(), day);
    assert.equal(realpathSync(join(root, 'assets', day)), join(raw, day));
  }
  assert.deepEqual([(await status(ana)).changes, (await status(bo)).changes, shelf()], [null, null, had]);
  /* a computer that has the shared folder, and not that clip in the same place */
  const moved = join(dir, 'disk 1');
  cpSync(footage, moved, { recursive: true, preserveTimestamps: true });
  shoot(join(raw, 'day4.mov'), '4');
  use(ana, 'film.html', 'day4.mov', raw);
  await sync(ana);
  await footageAt(bo, moved);
  const was = files(bo);
  await assert.rejects(sync(bo), (e) => code('footage-apart')(e) && assert.deepEqual(e.extra.files, ['assets/day4.mov']) === undefined);
  assert.deepEqual(files(bo), was);
  /* the same disk under another path there: the same clips, from where it is, and nothing for the others in that */
  cpSync(join(raw, 'day4.mov'), join(moved, 'raw/day4.mov'), { preserveTimestamps: true });
  assert.deepEqual(await sync(bo).then(({ sent, got }) => [sent, got]), [0, 1]);
  for (const day of ['day1.mov', 'day2.mov', 'day4.mov']) assert.equal(realpathSync(join(bo, 'assets', day)), join(moved, 'raw', day));
  assert.equal((await status(bo)).changes, null);
  await footageAt(bo, footage);
  assert.equal(realpathSync(join(bo, 'assets/day1.mov')), join(raw, 'day1.mov'));
  /* tidied, shot again or cleared away on the disk: as it is for everyone, and nobody's sync waits for it */
  mkdirSync(join(raw, 'monday'));
  renameSync(join(raw, 'day2.mov'), join(raw, 'monday/day2.mov'));
  unlinkSync(join(bo, 'assets/day2.mov'));
  symlinkSync(join(raw, 'monday/day2.mov'), join(bo, 'assets/day2.mov'));
  shoot(join(raw, 'day4.mov'), 'four');
  put(ana, 'film.html', read(ana, 'film.html').replaceAll('assets/day1.mov', 'assets/shot.mp4'));
  unlinkSync(join(ana, 'assets/day1.mov'));
  rmSync(join(raw, 'day1.mov'));
  for (const root of [ana, bo, ana]) await sync(root);
  for (const root of [ana, bo]) assert.deepEqual([realpathSync(join(root, 'assets/day2.mov')), (await status(root)).changes], [join(raw, 'monday/day2.mov'), null]);
  /* one linked another under that name but for a capital, while the other put the first in a timeline: each plays its own */
  for (const root of [ana, bo]) await sync(root);
  const second = realpathSync(join(ana, 'assets/day2.mov'));
  unlinkSync(join(ana, 'assets/day2.mov'));
  symlinkSync(join(raw, 'day4.mov'), join(ana, 'assets/Day2.mov'));
  for (const path of ['film.html', TAB]) put(ana, path, read(ana, path).replaceAll('assets/day2.mov', 'assets/Day2.mov'));
  await sync(ana);
  swap(bo, COVER, 'assets/cover.mp4', 'assets/day2.mov');
  await sync(bo);
  await sync(ana);
  for (const root of [ana, bo]) assert.deepEqual([realpathSync(join(root, plays(root, 'timelines/Clip 2', 'a'))), realpathSync(join(root, plays(root, 'covers/Wide', 'c')))], [join(raw, 'day4.mov'), second]);
  /* from a disk the others do not have */
  use(bo, TAB, 'day3.mov', away);
  await assert.rejects(sync(bo), (e) => code('linked')(e) && assert.deepEqual(e.extra.files, ['assets/day3.mov']) === undefined);
});

test('a folder of clips linked from the shared disk: what the other changes in it comes, the disk\'s own clips stay, and nothing private is reached by it', { skip: process.platform === 'win32' && 'links need rights there' }, async () => {
  const { dir, ana, bo, footage } = await pair();
  for (const name of ['a', 'b']) put(footage, `day1/${name}.mp4`, `clip ${name}`);
  symlinkSync(join(footage, 'day1'), join(ana, 'assets/day1'));
  put(ana, 'film.html', film(clip('one', 0, 'assets/day1/a.mp4'), clip('two', 10, 'assets/day1/b.mp4')));
  await sync(ana);
  await sync(bo);
  put(bo, 'assets/day1/a.mp4', 'clip a, cleaned');
  put(bo, 'assets/day1/c.mp4', 'clip c, of Bo');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/day1/c.mp4');
  await sync(bo);
  await sync(ana);
  assert.deepEqual(['a', 'b', 'c'].map((name) => read(ana, `assets/day1/${name}.mp4`)), ['clip a, cleaned', 'clip b', 'clip c, of Bo']);
  assert.deepEqual(['a', 'b'].map((name) => read(footage, `day1/${name}.mp4`)), ['clip a', 'clip b']);
  assert.deepEqual([(await status(ana)).changes, await sync(ana)], [null, { sent: 0, got: 0, before: null }]);
  /* a link someone put on the disk that leads to a file of this computer */
  put(dir, 'home/key.txt', 'private');
  mkdirSync(join(footage, 'day2'));
  symlinkSync(join(dir, 'home/key.txt'), join(footage, 'day2/words.txt'));
  symlinkSync(join(footage, 'day2'), join(ana, 'assets/day2'));
  put(ana, 'assets/words/index.html', '<!doctype html><script src="../day2/words.txt"></script>');
  put(ana, 'film.html', film(clip('one', 0), page('two', 10, 'assets/words/index.html')));
  await assert.rejects(sync(ana), (e) => code('linked')(e) && assert.deepEqual(e.extra.files, ['assets/day2/words.txt']) === undefined);
});

test('no room on the disk is said before anything comes', async (t) => {
  const { ana, bo } = await pair();
  put(ana, 'assets/new.mp4', 'Ana brought this');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/new.mp4');
  await sync(ana);
  const was = files(bo);
  t.mock.method(disk, 'free', async () => 1000);
  await assert.rejects(sync(bo), code('room'));
  assert.deepEqual(files(bo), was);
});

test('the shared film moving on between the look and the push: theirs is taken in, then ours goes', async () => {
  const { hub, ana, bo } = await pair();
  put(ana, 'assets/new.mp4', 'Ana brought this');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/new.mp4');
  swap(bo, TAB, 'at="10"', 'at="14"');
  let once = false;
  await sync(ana, { place: placeWith((shelf) => ({ async send(...args) { if (!once) { once = true; await sync(bo); } return shelf.send(...args); } })) });
  assert.equal(at(ana, TAB, 'b'), 14);
  await sync(bo);
  assert.deepEqual(files(ana), files(bo));
  /* refused for another reason, that is said, not tried again and again */
  if (process.platform === 'win32') return;
  put(hub, 'hooks/pre-receive', '#!/bin/sh\necho "error: GH013: Repository rule violations found" >&2\nexit 1\n');
  chmodSync(join(hub, 'hooks/pre-receive'), 0o755);
  swap(bo, TAB, 'at="14"', 'at="15"');
  await assert.rejects(sync(bo), code('rule'));
});

test('the person editing while a sync runs loses nothing', async () => {
  const { ana, bo } = await pair();
  put(ana, 'assets/new.mp4', 'Ana brought this');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/new.mp4');
  await sync(ana);
  let once = false;
  await sync(bo, { place: placeWith((shelf) => ({ async get(...args) { if (!once) { once = true; swap(bo, TAB, 'at="10"', 'at="18"'); } return shelf.get(...args); } })) });
  assert.deepEqual([at(bo, TAB, 'b'), read(bo, 'assets/new.mp4')], [18, 'Ana brought this']);
  await sync(ana);
  assert.equal(at(ana, TAB, 'b'), 18);
  /* also at the very moment theirs is put in the folder */
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  swap(ana, TAB, 'id="a"', 'id="a" volume="0.5"');
  await sync(ana);
  let edits = 0;
  await sync(bo, { choices: [], replacing: () => { if (!edits++) swap(bo, 'film.html', 'at="0"', 'at="1"'); } }).then(async (r) => { if ('conflicts' in r) await sync(bo, answer(r, 'mine')); });
  assert.equal(at(bo, 'film.html', 'one'), 1);
});

test('the power gone in the middle of a sync: what git left locked does not stop every sync after it', async () => {
  const { ana, bo } = await pair();
  swap(ana, 'film.html', 'at="10"', 'at="21"');
  await sync(ana);
  const lock = join(bo, '.openfilm/history/refs/openfilm/incoming.lock'), before = Date.now() / 1000 - 3600;
  writeFileSync(lock, '');
  utimesSync(lock, before, before);
  await sync(bo);
  assert.equal(at(bo, 'film.html', 'two'), 21);
  /* gone once ours was sent, before that was noted: what the person goes on with is never asked about against their own */
  const noted = git(bo, 'rev-parse', 'refs/openfilm/shared');
  swap(bo, TAB, 'at="10"', 'at="14"');
  await sync(bo);
  git(bo, 'update-ref', 'refs/openfilm/shared', noted);
  await sync(ana);
  swap(ana, 'film.html', 'at="21"', 'at="22"');
  await sync(ana);
  swap(bo, TAB, 'at="14"', 'at="20"');
  assert.deepEqual(await sync(bo).then(({ sent, got }) => [sent, got]), [1, 1]);
  assert.deepEqual([at(bo, 'film.html', 'two'), at(bo, TAB, 'b')], [22, 20]);
});

test('Studio killed at any moment of a sync: the film is whole, and the next sync ends it', { timeout: 120_000 }, async () => {
  const runner = `import { sync } from ${JSON.stringify(new URL('../../../packages/openfilm/studio/server/history-sync.mjs', import.meta.url).href)};
    process.stdout.write('go'); await sync(process.argv[1]); process.stdout.write('done');`;
  const { ana, bo } = await pair({ media: 'x'.repeat(3 << 20) });
  let ended = 0, killed = 0;
  for (let i = 0; i < 14; i += 1) {
    swap(ana, 'film.html', /at="(?!0")[\d.]+"/.exec(read(ana, 'film.html'))[0], `at="${20 + i}"`);
    put(ana, 'assets/shot.mp4', `${i}`.repeat(3 << 20));
    await sync(ana);
    swap(bo, TAB, /at="(?!0")[\d.]+"/.exec(read(bo, TAB))[0], `at="${40 + i}"`);
    const child = spawn(process.execPath, ['--input-type=module', '-e', runner, bo], { stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    child.stdout.on('data', (d) => { said += d; if (said === 'go') setTimeout(() => child.kill('SIGKILL'), i * 45); });
    await new Promise((done) => { child.on('exit', done); });
    if (said.endsWith('done')) ended += 1; else killed += 1;
    /* whole before it is ended: each timeline is one side's film or the other's, never part of one */
    assert.ok([19 + i, 20 + i, 10].includes(at(bo, 'film.html', 'two')), `the main timeline, killed after ${i * 45} ms`);
    assert.equal(at(bo, TAB, 'b'), 40 + i, 'the person\'s own work');
    await sync(bo);
    await sync(ana);
    assert.deepEqual([at(bo, 'film.html', 'two'), at(ana, TAB, 'b')], [20 + i, 40 + i]);
    assert.deepEqual(files(ana), files(bo));
  }
  assert.ok(killed >= 5, `${killed} killed, ${ended} ended by themselves`);
  sound(ana, bo);
});
