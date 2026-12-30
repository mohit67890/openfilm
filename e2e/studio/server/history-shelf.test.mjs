/** The media of a shared film in GitHub's releases (history-shelf.mjs), on a stand-in for GitHub that answers as its API is documented to. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './own-temp.mjs';
import { githubShelf, peopleOf, readyRepo } from '../../../packages/openfilm/studio/server/history-shelf.mjs';

const sha = (body) => createHash('sha256').update(body).digest('hex');
const code = (want) => (e) => { assert.equal(e.code, want, e.stack); return true; };

const USERS = { key: { login: 'ana', name: 'Ana Lima' }, bokey: { login: 'Bo-Lin', name: 'Bo Lin' } };
/** `on`: what goes wrong, by a request's `METHOD path`. A repository's `people` may open it, its `asked` ([{ id, login }]) are invited. */
async function github(t, { repos = {}, on = {} } = {}) {
  const seen = [], bodies = new Map();
  let id = 100;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), parts = [];
    seen.push({ is: `${req.method} ${url.pathname}`, auth: req.headers.authorization });
    const wrong = Object.entries(on).find(([at]) => `${req.method} ${url.pathname}`.includes(at));
    if (wrong?.[1](req, res)) return;
    for await (const part of req) parts.push(part);
    const body = Buffer.concat(parts), say = (status, what) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(what)); };
    if (url.pathname.startsWith('/stored/')) return res.end(bodies.get(Number(url.pathname.slice(8))));
    const me = USERS[req.headers.authorization?.replace('Bearer ', '')];
    if (!me) return say(401, {});
    if (url.pathname === '/user') return say(200, me);
    if (url.pathname === '/users/bo-lin') return say(200, { ...USERS.bokey, type: 'User' });
    if (url.pathname === '/users/a-company') return say(200, { login: 'a-company', type: 'Organization' });
    if (url.pathname === '/user/repository_invitations') return say(200, Object.entries(repos).flatMap(([name, r]) => (r.asked ?? []).filter((a) => a.login === me.login).map((a) => ({ id: a.id, repository: { full_name: name } }))));
    const yes = /^\/user\/repository_invitations\/(\d+)$/.exec(url.pathname);
    if (yes && req.method === 'PATCH') { for (const r of Object.values(repos)) { const a = r.asked?.find((x) => x.id === Number(yes[1])); if (a) { r.people.push(a.login); r.asked = r.asked.filter((x) => x !== a); } } res.writeHead(204); return res.end(); }
    if (url.pathname === '/user/repos') { const asked = JSON.parse(body); repos[`ana/${asked.name}`] = { private: asked.private, commits: asked.auto_init ? 1 : 0, releases: [] }; return say(201, { private: asked.private }); }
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
    if (rest === '/commits') return repo.commits ? say(200, [{}]) : say(409, { message: 'Git Repository is empty.' });
    if (rest === '/contents/README.md') { repo.commits = 1; return say(201, {}); }
    if (rest === '/releases') {
      if (!repo.commits) return say(422, { message: 'Repository is empty.' });
      const made = { id: id += 1, tag_name: JSON.parse(body).tag_name, assets: [] };
      repo.releases.push(made);
      return say(201, made);
    }
    const tag = /^\/releases\/tags\/(.+)$/.exec(rest);
    if (tag) { const found = repo.releases.find((r) => r.tag_name === tag[1]); return found ? say(200, found) : say(404, {}); }
    const one = /^\/releases\/assets\/(\d+)$/.exec(rest);
    if (one && req.method === 'DELETE') { for (const r of repo.releases) r.assets = r.assets.filter((a) => a.id !== Number(one[1])); res.writeHead(204); return res.end(); }
    if (one) { res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/stored/${one[1]}` }); return res.end(); }
    const release = repo.releases.find((r) => r.id === Number(/^\/releases\/(\d+)\/assets$/.exec(rest)?.[1]));
    if (req.method === 'GET') { const page = Number(url.searchParams.get('page')), per = Number(url.searchParams.get('per_page')); return say(200, release.assets.slice((page - 1) * per, page * per)); }
    const name = url.searchParams.get('name');
    if (release.assets.some((a) => a.name === name)) return say(422, { errors: [{ code: 'already_exists' }] });
    const asset = { id: id += 1, name, size: body.length, state: 'uploaded', digest: `sha256:${sha(body)}` };
    bodies.set(asset.id, body);
    release.assets.push(asset);
    return say(201, asset);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  return { hosts: { api: at, uploads: at }, repos, seen, bodies };
}
const file = (body) => { const path = join(mkdtempSync(join(tmpdir(), 'of-shelf-')), 'x'); writeFileSync(path, body); return { path, media: { sha256: sha(body), size: Buffer.byteLength(body) } }; };
const film = () => ({ 'ana/film': { private: true, commits: 1, releases: [] } });
const none = () => {};

test('media goes there and comes back the same, and the account\'s key goes to GitHub alone', async (t) => {
  const hub = await github(t, { repos: film() });
  const shelf = githubShelf({ repo: 'ana/film', token: 'key', hosts: hub.hosts });
  const some = [file('one'), file('two'), file('x'.repeat(3 << 20))];
  await Promise.all(some.map((f) => shelf.send(f.media, f.path, none)));
  assert.equal(hub.repos['ana/film'].releases.length, 1, 'one release, however many are sent at once');
  const other = githubShelf({ repo: 'ana/film', token: 'key', hosts: hub.hosts });
  assert.deepEqual(new Map([...await other.list()].sort()), new Map(some.map((f) => [f.media.sha256, f.media.size]).sort()));
  let heard = 0;
  await other.get(some[2].media, `${some[2].path}-back`, (n) => { heard += n; });
  assert.equal(readFileSync(`${some[2].path}-back`, 'utf8'), 'x'.repeat(3 << 20));
  assert.equal(heard, 3 << 20);
  assert.ok(hub.seen.filter((s) => s.is.includes('/stored/')).every((s) => !s.auth));
});

test('a file half there from before is sent anew, a full release is followed by another, one damaged there is not taken', async (t) => {
  const one = file('one'), hub = await github(t, { repos: film() }), repo = hub.repos['ana/film'];
  repo.releases.push({ id: 1, tag_name: 'openfilm-media-1', assets: [
    { id: 2, name: one.media.sha256, size: 1, state: 'starter' }, { id: 3, name: sha('bad'), size: 3, state: 'uploaded', digest: `sha256:${sha('other')}` },
    ...Array.from({ length: 899 }, (_, i) => ({ id: 1000 + i, name: sha(`had ${i}`), size: 5, state: 'uploaded' })),
  ] });
  const shelf = githubShelf({ repo: 'ana/film', token: 'key', hosts: hub.hosts });
  assert.equal((await shelf.list()).size, 899);
  await shelf.send(one.media, one.path, none);
  assert.deepEqual(repo.releases.map((r) => [r.tag_name, r.assets.length]), [['openfilm-media-1', 900], ['openfilm-media-2', 1]]);
  assert.equal((await shelf.list()).get(one.media.sha256), 3);
  await assert.rejects(shelf.get({ sha256: sha('bad'), size: 3 }, `${one.path}-bad`, none), code('missing-media'));
});

test('the line cut while a file goes or comes, and GitHub asking to wait, are "not reached"; a file changed on the way is caught', async (t) => {
  let wrong = 'send';
  const hub = await github(t, { repos: film(), on: {
    'POST /repos/ana/film/releases/': (req) => { if (wrong === 'send') req.once('data', () => req.destroy()); return wrong === 'send'; },
    'GET /stored/': (_, res) => {
      if (wrong === 'get') { res.writeHead(200, { 'content-length': '6000000' }); res.write('x'.repeat(1000)); setTimeout(() => res.destroy(), 20); }
      if (wrong === 'other') res.end('y'.repeat(6_000_000));
      return wrong === 'get' || wrong === 'other';
    },
    'GET /repos/ana/film/releases/tags': (_, res) => { if (wrong === 'wait') { res.writeHead(403, { 'retry-after': '60' }); res.end('{}'); } return wrong === 'wait'; },
  } });
  const big = file('x'.repeat(6_000_000)), shelf = githubShelf({ repo: 'ana/film', token: 'key', hosts: hub.hosts });
  await assert.rejects(shelf.send(big.media, big.path, none), code('offline'));
  wrong = '';
  await shelf.send(big.media, big.path, none);
  wrong = 'get';
  await assert.rejects(shelf.get(big.media, `${big.path}-back`, none), code('offline'));
  wrong = 'other';
  await assert.rejects(shelf.get(big.media, `${big.path}-back`, none), code('damaged-media'));
  wrong = 'wait';
  await assert.rejects(shelf.list(), code('offline'));
});

test('a film goes only to a private repository the person may add to; one of their own is made when there is none', async (t) => {
  const hub = await github(t, { repos: { 'ana/open': { private: false, commits: 1, releases: [] }, 'ana/empty': { private: true, commits: 0, releases: [] }, 'bo/read': { private: true, push: false, commits: 1, releases: [] } } });
  const ready = (repo, make) => readyRepo({ repo, token: 'key', make, hosts: hub.hosts });
  await assert.rejects(ready('ana/open', true), code('public'));
  await assert.rejects(ready('bo/read', true), code('access'));
  await assert.rejects(ready('bo/none', true), code('access'));
  await assert.rejects(ready('ana/new', false), code('access'));
  assert.equal(hub.repos['ana/new'], undefined);
  assert.deepEqual(await ready('ana/new', true), { name: 'Ana Lima' });
  assert.equal(hub.repos['ana/new'].private, true);
  /* one with nothing in it takes no release: begun first */
  await ready('ana/empty', true);
  const one = file('one');
  await githubShelf({ repo: 'ana/empty', token: 'key', hosts: hub.hosts }).send(one.media, one.path, none);
  assert.equal(hub.repos['ana/empty'].releases.length, 1);
});

test('one more person is let in by their name; asking for that film is their yes, and nobody else\'s; taken out, it is closed to them', async (t) => {
  const hub = await github(t, { repos: { 'ana/film': { private: true, commits: 1, releases: [], people: ['ana'], asked: [] }, 'ana/other': { private: true, commits: 1, releases: [], people: ['ana'], asked: [] } } });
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
