/** Two people with one film (history-sync.mjs): each a folder of their own, and a repository in a folder between them. */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import './own-temp.mjs';
import { checkoutVersion, log, saveVersion, status } from '../../../packages/openfilm/studio/server/history.mjs';
import { footageAt, isShared, openShared, placeOf, shareAt, sharingStatus, sizeToSend, sync, undoSync } from '../../../packages/openfilm/studio/server/history-sync.mjs';
import { disk } from '../../../packages/openfilm/studio/server/history-store.mjs';
import { historyHooks } from '../../../packages/openfilm/studio/server/plugin-hooks.mjs';
import { editProjectFilm, settleProjectFilm } from '../../../plugins/film/server/film.mjs';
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
const code = (want) => (e) => { assert.equal(e.code, want, e.stack); return true; };
/** Every file of a project's folder but Studio's own at the top, by its path. */
const files = (root, under = '') => Object.fromEntries(readdirSync(join(root, under), { withFileTypes: true }).flatMap((e) => {
  const path = under ? `${under}/${e.name}` : e.name;
  if (path === '.openfilm') return ['timelines.json', 'markers.json'].filter((n) => existsSync(join(root, path, n))).map((n) => [`${path}/${n}`, read(root, `${path}/${n}`)]);
  return e.isDirectory() ? Object.entries(files(root, path)) : [[path, readFileSync(join(root, path)).toString('base64')]];
}));
const git = (root, ...args) => execFileSync('git', ['--git-dir', join(root, '.openfilm/history'), ...args], { encoding: 'utf8' }).trim();

const TAB = 'timelines/Clip 2/film.html', COVER = 'covers/Wide/film.html';
/** Ana shares a film of two timelines, its footage on a disk both reach; Bo opens it. */
async function pair({ media = 'a shot' } = {}) {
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
});

test('two people in two timelines at once: both keep both, whoever syncs first', async () => {
  const { ana, bo } = await pair();
  swap(ana, 'film.html', 'at="10"', 'at="12"');
  swap(bo, TAB, 'at="10"', 'at="14"');
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await sync(ana);
  assert.deepEqual(await sharingStatus(bo, { look: true }).then(({ get, from }) => [get, from]), [1, ['Ana']]);
  assert.equal((await sync(bo)).got, 1);
  assert.equal((await sync(ana)).got, 1);
  assert.deepEqual([at(ana, 'film.html', 'two'), at(ana, TAB, 'b')], [12, 14]);
  assert.equal(read(ana, 'assets/new.mp4'), 'Bo brought this');
  assert.deepEqual(files(ana), files(bo));
  assert.deepEqual(await sharingStatus(ana, { look: true }).then(({ send, get }) => [send, get]), [0, 0]);
  sound(ana, bo);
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
  const kept = (await log(bo)).versions.filter((v) => v.by === 'Bo');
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
  rmSync(join(ana, 'timelines/Clip 2'), { recursive: true });
  rmSync(join(ana, 'timelines/Third'), { recursive: true });
  swap(bo, TAB, 'at="10"', 'at="15"');
  await sync(ana);
  const { conflicts } = await sync(bo);
  assert.deepEqual(conflicts.map((c) => [c.key, c.gone]), [['timelines/Clip 2', 'theirs']]);
  await sync(bo, { choices: conflicts[0].files.map((f) => ({ ...f, keep: 'mine' })) });
  assert.equal(at(bo, TAB, 'b'), 15);
  assert.equal(existsSync(join(bo, 'timelines/Third/film.html')), false);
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
  await assert.rejects(sync(bo), code('damaged-media'));
  rmSync(join(shelf, its));
  await assert.rejects(sync(bo), (e) => code('missing-media')(e) && assert.deepEqual(e.extra.files, ['assets/new.mp4']) === undefined);
  assert.deepEqual(files(bo), was);
  assert.equal((await status(bo)).changes, null);
  /* whoever has it sends it again, with nothing new of their own */
  await sync(ana);
  await sync(bo);
  assert.equal(read(bo, 'assets/new.mp4'), 'Ana brought this');
});

test('the repository has the edits alone: no video, sound or picture is ever in it', async () => {
  const { hub, ana, bo, footage } = await pair();
  put(bo, 'assets/new.mp4', 'Bo brought this');
  swap(bo, TAB, '../../assets/tab.mp4', '../../assets/new.mp4');
  await sync(bo);
  const ids = execFileSync('git', ['--git-dir', hub, 'rev-list', '--objects', '--all'], { encoding: 'utf8' }).trim().split('\n').map((l) => l.slice(0, 40));
  const all = execFileSync('git', ['--git-dir', hub, 'cat-file', '--batch'], { input: `${ids.join('\n')}\n`, encoding: 'latin1' });
  assert.match(all, /<video id="two"/);
  for (const media of ['a shot', 'only the cover has this', 'only the second timeline has this', 'Bo brought this']) {
    assert.ok(!all.includes(media), media);
    assert.ok(readdirSync(join(footage, 'OpenFilm media', 'hub')).some((n) => read(footage, `OpenFilm media/hub/${n}`) === media), media);
  }
  await sync(ana);
  assert.deepEqual(files(ana), files(bo));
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
  cpSync(footage, moved, { recursive: true });
  shoot(join(raw, 'day4.mov'), '4');
  use(ana, 'film.html', 'day4.mov', raw);
  await sync(ana);
  await footageAt(bo, moved);
  const was = files(bo);
  await assert.rejects(sync(bo), (e) => code('footage-apart')(e) && assert.deepEqual(e.extra.files, ['assets/day4.mov']) === undefined);
  assert.deepEqual(files(bo), was);
  await footageAt(bo, footage);
  await sync(bo);
  /* from a disk the others do not have */
  use(bo, TAB, 'day3.mov', away);
  await assert.rejects(sync(bo), (e) => code('linked')(e) && assert.deepEqual(e.extra.files, ['assets/day3.mov']) === undefined);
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
  const { ana, bo } = await pair();
  put(ana, 'assets/new.mp4', 'Ana brought this');
  swap(ana, 'film.html', 'assets/shot.mp4', 'assets/new.mp4');
  swap(bo, TAB, 'at="10"', 'at="14"');
  let once = false;
  await sync(ana, { place: placeWith((shelf) => ({ async send(...args) { if (!once) { once = true; await sync(bo); } return shelf.send(...args); } })) });
  assert.equal(at(ana, TAB, 'b'), 14);
  await sync(bo);
  assert.deepEqual(files(ana), files(bo));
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
