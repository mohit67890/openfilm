// @ts-check
/**
 * Where the media of a shared film is (history-sync.mjs): git holds a version's text and a pointer to each video, sound
 * and picture (history-store.mjs), and the media itself is beside it, each file once, under its sha256. On GitHub that is
 * the files of releases (`openfilm-media-1`, `-2`, …: a release holds a thousand), which take up to 2 GB a file and leave
 * the repository small. Nothing here ever takes away a file that arrived whole.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HistoryError } from './history-store.mjs';

/**
 * @typedef {{ sha256: string, size: number }} Media
 * @typedef {{
 *   list: () => Promise<Map<string, number>>,
 *   send: (media: Media, from: string, onBytes: (n: number) => void) => Promise<void>,
 *   get: (media: Media, to: string, onBytes: (n: number) => void) => Promise<void>,
 * }} Shelf   `list`: the files that are there whole, by sha256: their sizes
 */

export const offline = () => new HistoryError('GitHub cannot be reached', 503, 'offline');
export const refused = () => new HistoryError('GitHub does not let this account use that repository', 403, 'access');

const isSha = (/** @type {string} */ name) => /^[0-9a-f]{64}$/.test(name);

/** Hears the bytes that go by, and stops at the end when they are not what was named. @param {Media} media @param {(n: number) => void} onBytes */
function checked(media, onBytes) {
  const hash = createHash('sha256');
  let size = 0;
  return new Transform({
    transform(chunk, _, next) {
      hash.update(chunk); size += chunk.length;
      /* whoever hears of it can end it: a film being opened that the person cancels */
      try { onBytes(chunk.length); } catch (e) { next(/** @type {Error} */ (e)); return; }
      next(null, chunk);
    },
    flush(next) {
      const whole = size === media.size && hash.digest('hex') === media.sha256;
      next(whole ? null : new HistoryError('a video came damaged', 502, 'damaged-media'));
    },
  });
}

/** A folder as the place for media: another disk, a shared folder. @param {string} dir @returns {Shelf} */
export function folderShelf(dir) {
  return {
    async list() {
      const out = new Map();
      for (const name of await readdir(dir).catch(() => /** @type {string[]} */ ([]))) if (isSha(name)) out.set(name, (await stat(join(dir, name))).size);
      return out;
    },
    async send(media, from, onBytes) {
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `sending-${randomBytes(6).toString('hex')}`);
      try { await pipeline(createReadStream(from), checked(media, onBytes), createWriteStream(tmp)); await rename(tmp, join(dir, media.sha256)); }
      finally { await rm(tmp, { force: true }); }
    },
    async get(media, to, onBytes) {
      await pipeline(createReadStream(join(dir, media.sha256)), checked(media, onBytes), createWriteStream(to));
    },
  };
}

/* ── GitHub ──────────────────────────────────────────────────────────────── */

/** A connection on which nothing moved for this long is over. */
const QUIET_MS = 60_000;
/** GitHub takes its time to answer once a big file is there. */
const TAKING_IN_MS = 5 * 60_000;
const TAG = 'openfilm-media-';
const PER_RELEASE = 900;
const LARGEST = 2 * 1024 ** 3 - 1;

/**
 * One request: → its answer, once its head is there. `body`: a text, or a file sent as it is read.
 * @param {string} url @param {{ method?: string, headers?: Record<string, string>, body?: string, file?: { path: string, media: Media, onBytes: (n: number) => void } }} [o]
 * @returns {Promise<import('node:http').IncomingMessage>}
 */
function ask(url, { method = 'GET', headers = {}, body, file } = {}) {
  return new Promise((done, fail) => {
    const make = url.startsWith('http://') ? httpRequest : httpsRequest;
    const length = file ? { 'content-type': 'application/octet-stream', 'content-length': String(file.media.size) }
      : body != null ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {};
    const req = make(url, { method, headers: { 'user-agent': 'openfilm', ...length, ...headers }, timeout: file ? TAKING_IN_MS : QUIET_MS }, (res) => {
      res.setTimeout(QUIET_MS, () => res.destroy(offline()));
      done(res);
    });
    req.on('timeout', () => req.destroy(offline()));
    req.on('error', (e) => fail(e instanceof HistoryError ? e : offline()));
    if (file) pipeline(createReadStream(file.path), checked(file.media, file.onBytes), req).catch((e) => { req.destroy(); fail(e instanceof HistoryError ? e : offline()); });
    else req.end(body);
  });
}

/** @param {import('node:http').IncomingMessage} res */
async function textOf(res) {
  /** @type {Buffer[]} */
  const parts = [];
  try { for await (const part of res) parts.push(part); } catch { throw offline(); }
  return Buffer.concat(parts).toString('utf8');
}

/** Where GitHub is: its own addresses, or a test's. @typedef {{ api: string, uploads: string }} Hosts */
/** @type {Hosts} */
const GITHUB = { api: 'https://api.github.com', uploads: 'https://uploads.github.com' };

const signed = (/** @type {string} */ token) => ({ authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' });
/** What an answer that is not a yes means: too many asked at once is a wait, as no connection is. @param {import('node:http').IncomingMessage} res @param {string} text */
function troubleOf(res, text) {
  const code = res.statusCode ?? 0;
  if (code >= 500 || code === 429 || (code === 403 && (res.headers['retry-after'] || res.headers['x-ratelimit-remaining'] === '0'))) return offline();
  if (code === 401 || code === 403 || code === 404) return refused();
  return new HistoryError(`GitHub refused: ${text.slice(0, 200)}`, 502, 'refused');
}
/** @param {string} token @param {Hosts} hosts */
const caller = (token, { api }) => async (/** @type {string} */ path, /** @type {{ method?: string, body?: unknown, none?: number }} */ { method, body, none } = {}) => {
  const res = await ask(`${api}${path}`, { method, headers: signed(token), ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await textOf(res), code = res.statusCode ?? 0;
  if (code === none) return null;
  if (code < 200 || code > 299) throw troubleOf(res, text);
  return text ? JSON.parse(text) : null;
};

/** The account's name in addresses. @param {string} token @returns {Promise<string>} */
export const loginOf = async (token) => (await caller(token, GITHUB)('/user')).login;

/**
 * The repository a film is shared in, looked at before anything goes there: private, and this account may add to it.
 * `make`: made, private, when the person has none of that name. → what this account is called there.
 * @param {{ repo: string, token: string, make?: boolean, hosts?: Hosts }} o @returns {Promise<{ name: string }>}
 */
export async function readyRepo({ repo, token, make = false, hosts = GITHUB }) {
  const call = caller(token, hosts), [owner, name] = repo.split('/');
  let found = await call(`/repos/${repo}`, { none: 404 });
  const me = make || !found ? await call('/user') : null;
  if (!found && me.login.toLowerCase() !== owner.toLowerCase()) {
    /* invited, and not said yes yet: asking for that very film is the yes */
    const asked = await call('/user/repository_invitations?per_page=100', { none: 403 });
    const mine = asked?.find((/** @type {any} */ i) => i.repository?.full_name?.toLowerCase() === repo.toLowerCase());
    if (mine) { await call(`/user/repository_invitations/${mine.id}`, { method: 'PATCH' }); found = await call(`/repos/${repo}`, { none: 404 }); }
  }
  if (!found) {
    if (!make || me.login.toLowerCase() !== owner.toLowerCase()) throw refused();
    found = await call('/user/repos', { method: 'POST', body: { name, private: true, auto_init: true, description: 'A film shared from OpenFilm' } });
  }
  if (!found.private) throw new HistoryError('that repository is public: everyone could see the film and its footage', 409, 'public');
  if (found.permissions && !found.permissions.push) throw refused();
  /* a repository with nothing in it takes no release */
  if (make && !(await call(`/repos/${repo}/commits?per_page=1`, { none: 409 }))) {
    await call(`/repos/${repo}/contents/README.md`, { method: 'PUT', body: { message: 'Begin', content: Buffer.from('# A film shared from OpenFilm\n\nOpen it in OpenFilm: Projects, Get from GitHub, this page\'s address.\n').toString('base64') } });
  }
  return { name: me ? String(me.name || me.login) : '' };
}

/** Someone who can open a shared film: `waiting`: invited, and not said yes yet. @typedef {{ login: string, me?: boolean, waiting?: boolean }} Person */

/**
 * Who can open the film shared in `repo`: everyone there, or, first, one more invited (`add`) or taken out (`remove`),
 * by their name in GitHub's addresses. `find`: only who that is, before they are let in.
 * @param {{ repo: string, token: string, find?: string, add?: string, remove?: string, hosts?: Hosts }} o
 * @returns {Promise<{ people: Person[], owner: boolean } | { found: { login: string, name: string } }>}
 */
export async function peopleOf({ repo, token, find, add, remove, hosts = GITHUB }) {
  const call = caller(token, hosts), at = `/repos/${repo}`;
  const nobody = () => new HistoryError('nobody on GitHub has that name', 404, 'person');
  const named = (/** @type {string} */ said) => {
    const login = said.trim().replace(/^@/, '');
    if (!/^[a-z\d](?:-?[a-z\d]){0,38}$/i.test(login)) throw nobody();
    return login;
  };
  if (find !== undefined) {
    const who = await call(`/users/${named(find)}`, { none: 404 });
    if (who?.type !== 'User') throw nobody();
    return { found: { login: who.login, name: String(who.name || who.login) } };
  }
  /* who is waiting is told to the owner alone */
  const invited = async () => /** @type {any[]} */ (await call(`${at}/invitations?per_page=100`).catch((e) => { if (e.code !== 'access') throw e; return []; })).filter((i) => i.invitee);
  if (add !== undefined) await call(`${at}/collaborators/${named(add)}`, { method: 'PUT', body: { permission: 'push' } });
  if (remove !== undefined) {
    const login = named(remove), waits = (await invited()).find((i) => i.invitee.login.toLowerCase() === login.toLowerCase());
    await call(waits ? `${at}/invitations/${waits.id}` : `${at}/collaborators/${login}`, { method: 'DELETE' });
  }
  const [me, there, waiting] = await Promise.all([call('/user'), call(`${at}/collaborators?per_page=100`), invited()]);
  return {
    people: [...there.map((/** @type {any} */ p) => ({ login: p.login, ...(p.login === me.login ? { me: true } : {}) })), ...waiting.map((i) => ({ login: i.invitee.login, waiting: true }))],
    owner: there.some((/** @type {any} */ p) => p.login === me.login && p.permissions?.admin),
  };
}

/**
 * The media of the film shared in a GitHub repository.
 * @param {{ repo: string, token: string, hosts?: Hosts }} o `repo`: owner/name @returns {Shelf}
 */
export function githubShelf({ repo, token, hosts = GITHUB }) {
  const auth = signed(token), at = `/repos/${repo}`, call = caller(token, hosts);
  /** @typedef {{ id: number, name: string, size: number, state: string, digest?: string }} Asset */
  /** @typedef {{ id: number, n: number, assets: Asset[] }[]} Releases */
  const read = async () => {
    /** @type {Releases} */
    const found = [];
    for (let n = 1; ; n += 1) {
      const release = await call(`${at}/releases/tags/${TAG}${n}`, { none: 404 });
      if (!release) break;
      /** @type {Asset[]} */
      const assets = [];
      for (let page = 1; ; page += 1) {
        const some = await call(`${at}/releases/${release.id}/assets?per_page=100&page=${page}`);
        assets.push(...some);
        if (some.length < 100) break;
      }
      found.push({ id: release.id, n, assets });
    }
    return found;
  };
  /** The releases that hold media, in order: read once for all that ask at the same time. @type {Promise<Releases> | null} */
  let releases = null;
  const load = () => {
    const reading = read();
    releases = reading;
    reading.catch(() => { if (releases === reading) releases = null; });
    return reading;
  };
  const whole = (/** @type {Asset} */ a) => a.state === 'uploaded' && isSha(a.name) && (!a.digest || a.digest === `sha256:${a.name}`);
  /** The release the next file goes to: made when there is none, or the last is full. One at a time, or two would be made. */
  let making = Promise.resolve();
  const room = () => {
    const next = making.then(async () => {
      const known = await (releases ?? load()), last = known.at(-1);
      if (last && last.assets.length < PER_RELEASE) return last;
      const n = (last?.n ?? 0) + 1;
      const made = await call(`${at}/releases`, { method: 'POST', body: { tag_name: `${TAG}${n}`, name: `Media of this film (${n})`, body: 'The videos, sounds and pictures of this OpenFilm film. Versions of the film need them: do not delete.' } });
      const release = { id: made.id, n, assets: /** @type {Asset[]} */ ([]) };
      known.push(release);
      return release;
    });
    making = next.then(() => {}, () => {});
    return next;
  };
  return {
    async list() {
      return new Map((await load()).flatMap((r) => r.assets.filter(whole).map((a) => [a.name, a.size])));
    },
    async send(media, from, onBytes) {
      if (media.size > LARGEST) throw new HistoryError('GitHub takes files up to 2 GB', 413, 'too-large', { sha256: media.sha256 });
      /* what an upload cut off left under the name */
      for (const r of await (releases ?? load())) {
        for (const a of r.assets.filter((x) => x.name === media.sha256 && !whole(x))) {
          await call(`${at}/releases/assets/${a.id}`, { method: 'DELETE', none: 404 });
          r.assets.splice(r.assets.indexOf(a), 1);
        }
      }
      const release = await room();
      const res = await ask(`${hosts.uploads}${at}/releases/${release.id}/assets?name=${media.sha256}`, { method: 'POST', headers: auth, file: { path: from, media, onBytes } });
      const text = await textOf(res);
      if (res.statusCode !== 201) throw troubleOf(res, text);
      const asset = /** @type {Asset} */ (JSON.parse(text));
      if (!whole(asset) || asset.size !== media.size) throw new HistoryError('a video did not arrive whole', 502, 'damaged-media');
      release.assets.push(asset);
    },
    async get(media, to, onBytes) {
      const asset = (await (releases ?? load())).flatMap((r) => r.assets).find((a) => a.name === media.sha256 && whole(a));
      if (!asset) throw new HistoryError('a video of the shared film is not there', 404, 'missing-media');
      let res = await ask(`${hosts.api}${at}/releases/assets/${asset.id}`, { headers: { ...auth, accept: 'application/octet-stream' } });
      /* GitHub answers with where the file is; that place is asked without the account's key */
      if ([301, 302, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) { res.resume(); res = await ask(res.headers.location); }
      if (res.statusCode !== 200) { res.resume(); throw troubleOf(res, ''); }
      try { await pipeline(res, checked(media, onBytes), createWriteStream(to)); }
      catch (e) { throw e instanceof HistoryError || /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOSPC' ? e : offline(); }
    },
  };
}
