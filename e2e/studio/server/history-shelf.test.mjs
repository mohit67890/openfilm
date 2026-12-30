/** What a shared film is kept in (history-shelf.mjs): its media in a folder on a shared disk, and who may open it on GitHub, on a stand-in that answers as GitHub's API is documented to. */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './own-temp.mjs';
import { linkAllowed } from '../../../packages/openfilm/src/media-links.mjs';
import { folderShelf, footageFolder, peopleOf, readyRepo } from '../../../packages/openfilm/studio/server/history-shelf.mjs';

before(() => { process.env.OPENFILM_HOME = mkdtempSync(join(tmpdir(), 'of-shelf-home-')); });

const sha = (body) => createHash('sha256').update(body).digest('hex');
const code = (want) => (e) => { assert.equal(e.code, want, e.stack); return true; };

const USERS = { key: { login: 'ana', name: 'Ana Lima' }, bokey: { login: 'Bo-Lin', name: 'Bo Lin' } };
/** `on`: what goes wrong, by a request's `METHOD path`. A repository's `people` may open it, its `asked` ([{ id, login }]) are invited. */
async function github(t, { repos = {}, on = {} } = {}) {
  let id = 100;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), parts = [];
    const wrong = Object.entries(on).find(([at]) => `${req.method} ${url.pathname}`.includes(at));
    if (wrong?.[1](req, res)) return;
    for await (const part of req) parts.push(part);
    const body = Buffer.concat(parts), say = (status, what) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(what)); };
    const me = USERS[req.headers.authorization?.replace('Bearer ', '')];
    if (!me) return say(401, {});
    if (url.pathname === '/user') return say(200, me);
    if (url.pathname === '/users/bo-lin') return say(200, { ...USERS.bokey, type: 'User' });
    if (url.pathname === '/users/a-company') return say(200, { login: 'a-company', type: 'Organization' });
    if (url.pathname === '/user/repository_invitations') return say(200, Object.entries(repos).flatMap(([name, r]) => (r.asked ?? []).filter((a) => a.login === me.login).map((a) => ({ id: a.id, repository: { full_name: name } }))));
    const yes = /^\/user\/repository_invitations\/(\d+)$/.exec(url.pathname);
    if (yes && req.method === 'PATCH') { for (const r of Object.values(repos)) { const a = r.asked?.find((x) => x.id === Number(yes[1])); if (a) { r.people.push(a.login); r.asked = r.asked.filter((x) => x !== a); } } res.writeHead(204); return res.end(); }
    if (url.pathname === '/user/repos') { const asked = JSON.parse(body); repos[`ana/${asked.name}`] = { private: asked.private }; return say(201, { private: asked.private }); }
    const m = /^\/repos\/([^/]+\/[^/]+)(.*)$/.exec(url.pathname), repo = m && repos[m[1]], rest = m?.[2];
    if (!repo || (repo.people && !repo.people.includes(me.login))) return say(404, {});
    const owns = m[1].startsWith(`${me.login}/`);
    if (rest === '/collaborators') return say(200, repo.people.map((login) => ({ login, permissions: { admin: m[1].startsWith(`${login}/`) } })));
    if (/^\/(collaborators|invitations)/.test(rest) && !owns) return say(403, {});
    if (rest === '/invitations') return say(200, repo.asked.map((a) => ({ id: a.id, invitee: { login: a.login } })));
    if (rest.startsWith('/invitations/')) { repo.asked = repo.asked.filter((a) => a.id !== Number(rest.slice(13))); res.writeHead(204); return res.end(); }
    if (rest.startsWith('/collaborators/')) {
      const login = Object.values(USERS).find((u) => u.login.toLowerCase() === rest.slice(15).toLowerCase()).login;
      if (req.method === 'DELETE') repo.people = repo.people.filter((p) => p !== login);
      else { assert.deepEqual(JSON.parse(body), { permission: 'push' }); repo.asked.push({ id: id += 1, login }); return say(201, {}); }
      res.writeHead(204); return res.end();
    }
    if (!rest) return say(200, { private: repo.private, permissions: { push: repo.push !== false } });
    return say(404, {});
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  return { hosts: { api: at }, repos };
}
const file = (body) => { const path = join(mkdtempSync(join(tmpdir(), 'of-shelf-')), 'x'); writeFileSync(path, body); return { path, media: { sha256: sha(body), size: Buffer.byteLength(body) } }; };
const none = () => {};

test('media goes to the shared folder and comes back the same; one damaged there is not taken, one given up half way is cleared', async () => {
  const disk = mkdtempSync(join(tmpdir(), 'of-shelf-disk-')), shelf = folderShelf(disk, 'film'), at = join(disk, 'OpenFilm media', 'film');
  assert.equal((await shelf.list()).size, 0);
  const some = [file('one'), file('x'.repeat(3 << 20))];
  await Promise.all(some.map((f) => shelf.send(f.media, f.path, none)));
  assert.deepEqual(readdirSync(disk), ['OpenFilm media'], 'in one folder of its own, beside what else is on the disk');
  for (const [name, old] of [['sending-0123456789ab', true], ['sending-ba9876543210', false], ['notes.txt', true]]) { writeFileSync(join(at, name), 'half'); if (old) utimesSync(join(at, name), 1, 1); }
  assert.deepEqual(new Map([...await folderShelf(disk, 'film').list()].sort()), new Map(some.map((f) => [f.media.sha256, f.media.size]).sort()));
  assert.deepEqual(readdirSync(at).filter((n) => n.length < 64).sort(), ['notes.txt', 'sending-ba9876543210']);
  let heard = 0;
  await shelf.get(some[1].media, `${some[1].path}-back`, (n) => { heard += n; });
  assert.deepEqual([readFileSync(`${some[1].path}-back`, 'utf8'), heard], ['x'.repeat(3 << 20), 3 << 20]);
  writeFileSync(join(at, some[0].media.sha256), 'onE');
  await assert.rejects(shelf.get(some[0].media, `${some[0].path}-back`, none), code('damaged-media'));
});

test('a shared disk that is not there is said, and no folder of its name is made in its place', async () => {
  const disk = join(mkdtempSync(join(tmpdir(), 'of-shelf-away-')), 'Footage'), one = file('one'), shelf = folderShelf(disk, 'film');
  await assert.rejects(shelf.list(), code('footage-away'));
  await assert.rejects(shelf.send(one.media, one.path, none), code('footage-away'));
  await assert.rejects(footageFolder(disk, tmpdir()), code('footage-away'));
  assert.ok(!existsSync(disk));
  await assert.rejects(folderShelf(undefined, 'film').list(), code('footage'));
});

test('the folder chosen is on this computer, outside the film, and may be written to; what is in it may be linked then', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'of-shelf-choose-'))), root = join(dir, 'film'), disk = join(dir, 'disk');
  for (const at of [join(root, 'assets'), disk]) mkdirSync(at, { recursive: true });
  for (const no of ['disk', '', null, root, join(root, 'assets')]) await assert.rejects(footageFolder(no, root), code('footage'), String(no));
  writeFileSync(join(dir, 'a file'), '');
  await assert.rejects(footageFolder(join(dir, 'a file'), root), code('footage'));
  assert.ok(!linkAllowed(join(disk, 'raw/day1.mov')));
  assert.equal(await footageFolder(disk, root), disk);
  assert.ok(linkAllowed(join(disk, 'raw/day1.mov')));
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  chmodSync(disk, 0o500);
  await assert.rejects(footageFolder(disk, root), code('footage-away'));
  chmodSync(disk, 0o700);
});

test('a film goes only to a private repository the person may add to; one of their own is made when there is none', async (t) => {
  const hub = await github(t, { repos: { 'ana/open': { private: false }, 'bo/read': { private: true, push: false } } });
  const ready = (repo, make) => readyRepo({ repo, token: 'key', make, hosts: hub.hosts });
  await assert.rejects(ready('ana/open', true), code('public'));
  await assert.rejects(ready('bo/read', true), code('access'));
  await assert.rejects(ready('bo/none', true), code('access'));
  await assert.rejects(ready('ana/new', false), code('access'));
  assert.equal(hub.repos['ana/new'], undefined);
  assert.deepEqual(await ready('ana/new', true), { name: 'Ana Lima' });
  assert.equal(hub.repos['ana/new'].private, true);
});

test('one more person is let in by their name; asking for that film is their yes, and nobody else\'s; taken out, it is closed to them', async (t) => {
  const hub = await github(t, { repos: { 'ana/film': { private: true, people: ['ana'], asked: [] }, 'ana/other': { private: true, people: ['ana'], asked: [] } } });
  const people = (o, token = 'key') => peopleOf({ repo: 'ana/film', token, hosts: hub.hosts, ...o });
  const enter = (repo) => readyRepo({ repo, token: 'bokey', hosts: hub.hosts });
  assert.deepEqual(await people({ find: ' @bo-lin ' }), { found: { login: 'Bo-Lin', name: 'Bo Lin' } });
  for (const find of ['nobody-here', 'a-company', '../../user', '']) await assert.rejects(people({ find }), code('person'), find);
  await assert.rejects(enter('ana/film'), code('access'));
  assert.deepEqual(await people({ add: 'Bo-Lin' }), { people: [{ login: 'ana', me: true }, { login: 'Bo-Lin', waiting: true }], owner: true });
  await assert.rejects(enter('ana/other'), code('access'));
  await enter('ana/film');
  assert.deepEqual(await people({}, 'bokey'), { people: [{ login: 'ana' }, { login: 'Bo-Lin', me: true }], owner: false });
  assert.deepEqual((await people({ remove: 'bo-lin' })).people, [{ login: 'ana', me: true }]);
  await assert.rejects(enter('ana/film'), code('access'));
  /* one invited and not there yet is taken back the same way */
  await people({ add: 'Bo-Lin' });
  assert.deepEqual((await people({ remove: 'Bo-Lin' })).people, [{ login: 'ana', me: true }]);
  await assert.rejects(enter('ana/film'), code('access'));
});
