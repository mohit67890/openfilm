// @ts-check
/**
 * What a shared film (history-sync.mjs) is kept in. Its versions, which are text with a pointer to each video, sound and
 * picture (history-store.mjs), are in a private repository on GitHub. The media itself never goes there: it is in a folder
 * on a disk everyone on the film reaches, each file once, under its sha256. Where that folder is, each person says on
 * their own computer. One that is not there is said, never made: for a disk not plugged in, a folder of its name on this
 * one would take its place. Nothing here ever takes away a file that arrived whole.
 */
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { addLinkedPlaces } from '../../src/media-links.mjs';
import { within } from './browse.mjs';
import { HistoryError, isFull } from './history-store.mjs';

/**
 * @typedef {{ sha256: string, size: number }} Media
 * @typedef {{
 *   list: () => Promise<Map<string, number>>,
 *   send: (media: Media, from: string, onBytes: (n: number) => void) => Promise<void>,
 *   get: (media: Media, to: string, onBytes: (n: number) => void) => Promise<void>,
 *   askAgain: (media: Media) => Promise<void>,
 *   asked: (shas: string[]) => Promise<string[]>,
 *   whole: (media: Media) => Promise<boolean>,
 * }} Shelf   `list`: the files that are there, by sha256: their sizes (another than the file's own: it is still on its way);
 *   `askAgain`: noted of one that is not whole here, for whoever sends to look at theirs (`asked`, `whole`): it stays, as a
 *   disk kept in a cloud may only not have brought all of it yet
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

const away = (/** @type {string} */ path) => new HistoryError('the shared footage folder cannot be used', 409, 'footage-away', { path });
const none = () => new HistoryError('no folder on a shared disk was chosen for the footage', 409, 'footage');
/** What went wrong with a file there, as the person is told it. @param {any} e @param {string} footage */
const told = (e, footage) => (typeof e?.errno === 'number' ? (isFull(e) ? new HistoryError('the shared disk is full', 507, 'footage-full') : away(footage)) : e);

/**
 * The folder a person chose for the footage of the film at `root`, by its real path: there, theirs to write in, and not in
 * the film itself. What lies in it may be linked from the film from now on. @param {unknown} path @param {string} root @returns {Promise<string>}
 */
export async function footageFolder(path, root) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw none();
  const real = await realpath(path).catch(() => { throw away(path); });
  if (!(await stat(real)).isDirectory() || within(await realpath(root), real)) throw none();
  await access(real, constants.R_OK | constants.W_OK).catch(() => { throw away(path); });
  addLinkedPlaces([real]);
  return real;
}

const IN = 'OpenFilm media';
/** One being sent has this name until it is whole; one this old was given up. */
const SENDING = /^sending-[0-9a-f]{12}$/, GIVEN_UP_MS = 24 * 3600e3;

/** The media of the film `film` in the folder `footage`, in a folder of its own there. @param {string | undefined} footage @param {string} film @returns {Shelf} */
export function folderShelf(footage = '', film) {
  const dirs = [join(footage, IN), join(footage, IN, film)], dir = dirs[1];
  const there = async () => {
    if (!footage) throw none();
    if (!(await stat(footage).catch(() => null))?.isDirectory()) throw away(footage);
  };
  return {
    async list() {
      await there();
      const names = await readdir(dir).catch((e) => { if (e.code === 'ENOENT') return /** @type {string[]} */ ([]); throw told(e, footage); });
      const out = new Map();
      await Promise.all(names.map(async (name) => {
        const st = isSha(name) || SENDING.test(name) ? await stat(join(dir, name)).catch(() => null) : null;
        if (st && isSha(name)) out.set(name, st.size);
        else if (st && Date.now() - st.mtimeMs > GIVEN_UP_MS) await rm(join(dir, name), { force: true }).catch(() => {});
      }));
      return out;
    },
    async send(media, from, onBytes) {
      await there();
      /* one name for it from this folder, so what a copy that was cut off left there is written over by the next */
      const tmp = join(dir, `sending-${createHash('sha256').update(`${hostname()}\0${from}\0${media.sha256}`).digest('hex').slice(0, 12)}`);
      try {
        for (const at of dirs) await mkdir(at).catch((e) => { if (e.code !== 'EEXIST') throw e; });
        await pipeline(createReadStream(from), checked(media, onBytes), createWriteStream(tmp, { flush: true }));
        await rename(tmp, join(dir, media.sha256));
        await rm(join(dir, `again-${media.sha256}`), { force: true });
      } catch (e) { throw told(e, footage); }
      finally { await rm(tmp, { force: true }).catch(() => {}); }
    },
    async get(media, to, onBytes) {
      try { await pipeline(createReadStream(join(dir, media.sha256)), checked(media, onBytes), createWriteStream(to)); }
      catch (e) { throw isFull(e) ? e : told(e, footage); }
    },
    async askAgain(media) { await writeFile(join(dir, `again-${media.sha256}`), '').catch(() => {}); },
    async asked(shas) {
      const names = new Set(await readdir(dir).catch(() => /** @type {string[]} */ ([])));
      return shas.filter((sha) => names.has(`again-${sha}`));
    },
    async whole(media) {
      const good = await pipeline(createReadStream(join(dir, media.sha256)), checked(media, () => {}), async function (from) { for await (const _ of from); }).then(() => true, () => false);
      if (good) await rm(join(dir, `again-${media.sha256}`), { force: true }).catch(() => {});
      return good;
    },
  };
}

/* ── GitHub ──────────────────────────────────────────────────────────────── */

/** A connection on which nothing moved for this long is over. */
const QUIET_MS = 60_000;

/** One request: → its answer, once its head is there. @param {string} url @param {{ method?: string, headers?: Record<string, string>, body?: string }} [o] @returns {Promise<import('node:http').IncomingMessage>} */
function ask(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const make = url.startsWith('http://') ? httpRequest : httpsRequest;
    const length = body != null ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {};
    const req = make(url, { method, headers: { 'user-agent': 'openfilm', ...length, ...headers }, timeout: QUIET_MS }, (res) => {
      res.setTimeout(QUIET_MS, () => res.destroy(offline()));
      done(res);
    });
    req.on('timeout', () => req.destroy(offline()));
    req.on('error', () => fail(offline()));
    req.end(body);
  });
}

/** @param {import('node:http').IncomingMessage} res */
async function textOf(res) {
  /** @type {Buffer[]} */
  const parts = [];
  try { for await (const part of res) parts.push(part); } catch { throw offline(); }
  return Buffer.concat(parts).toString('utf8');
}

/** Where GitHub is: its own address, or a test's. @typedef {{ api: string }} Hosts */
/** @type {Hosts} */
const GITHUB = { api: 'https://api.github.com' };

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
  if (!found.private) throw new HistoryError('that repository is public: everyone could see the film', 409, 'public');
  if (found.permissions && !found.permissions.push) throw refused();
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
