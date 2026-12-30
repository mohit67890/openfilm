// @ts-check
/**
 * A film shared by several people: each has the project whole, with its version history (history.mjs), and `sync` brings
 * the two together over a repository they all reach. It is git: the versions are pushed and fetched as they are, on a
 * branch of their own (BRANCH), by the person's git. Media goes through a folder on a shared disk (history-shelf.mjs); big
 * footage linked from that folder (src/media-links.mjs) stays where it is, and is the same file for everyone.
 *
 * What it promises, and how:
 *
 *   nothing is lost     what the folder holds is a version before anything else; the shared film is only ever added to
 *                       (never a forced push), and a sync can be taken back (`undoSync`)
 *   nothing is guessed  two people's work is joined file by file, never inside one: a timeline both changed is asked
 *                       about (`conflicts`). A film's clips say when they start, so lines of two edits put together can
 *                       read well and play wrong. Only Studio's own state (markers, names of timelines) is joined within
 *   all of it, or none  their media is here, whole, before the first file of the folder is touched; ours is there before
 *                       the version that needs it is. What stops it half way leaves the film as it was, and the next
 *                       sync goes on from there
 *
 * SHARED names the last version of the shared film this folder has taken in: what both sides started from. It is that and
 * not the versions' own common one that changes are told from: a person who went back to an old version and saved it
 * changed what came after, and that is asked about too (`back`).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { within } from './browse.mjs';
import { eachLimited } from './clone.mjs';
import { readSharing, writeSharing } from './history-records.mjs';
import { acting, asItIs, historyDir, reading } from './history-open.mjs';
import { bringBack } from './history-restore.mjs';
import { SHARED, commitFolder, folderNow, headOf, keptFirst, kindOf, lostNow, messageOf } from './history.mjs';
import { githubToken } from './github-account.mjs';
import { versionFiles } from './history-files.mjs';
import { folderShelf, footageFolder, loginOf, offline, peopleOf, readyRepo, refused } from './history-shelf.mjs';
import { HistoryError, disk, isFull, noRoom, readTree, readVersion, textOf, writeTree } from './history-store.mjs';
import { historyHooks } from './plugin-hooks.mjs';

/** @typedef {import('./history-store.mjs').Repo} Repo @typedef {import('./history-store.mjs').Version} Version @typedef {import('./history-shelf.mjs').Shelf} Shelf */
/** @typedef {import('./history-shelf.mjs').Media} Media @typedef {import('./history-store.mjs').Progress} Progress */
/**
 * @typedef {{ path: string, mine: string | null, theirs: string | null }} Clash   a file both changed: what each has of it (null: it is gone)
 * @typedef {{ key: string, name: string, by: string, files: Clash[], gone?: 'mine' | 'theirs', folder?: string }} Conflict   a
 *   timeline, or a file, both changed; `by`: who changed the shared one; `gone`: the side that deleted it; `folder`: where a
 *   timeline is ('': the project's own), so a version can be shown there
 * @typedef {Clash & { keep: 'mine' | 'theirs' }} Choice
 * @typedef {{ sent: number, got: number, before: string | null } | Clashed | { back: string, parts: string[] }} Synced
 *   `sent`, `got`: how many versions; `before`: the version to go back to for the film as it was, when it changed
 * @typedef {{ conflicts: Conflict[], mine: string, theirs: string }} Clashed   what to ask, and the two versions it is about
 */

/** The shared film's branch: a repository's other branches are nothing of ours. */
const BRANCH = 'refs/heads/openfilm';
/** The shared film as it was last looked at. */
const INCOMING = 'refs/openfilm/incoming';
const MOVING = 3;

/* ── where it is shared ──────────────────────────────────────────────────── */

/** A repository on GitHub as `owner/name`; null: not one. @param {string} url */
export const githubRepo = (url) => /^https:\/\/github\.com\/([A-Za-z0-9][\w.-]*\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;

const signedOut = () => new HistoryError('not signed in to GitHub: run `gh auth login`', 401, 'signed-out');

/** What is asked of the place a film is shared: git's address and the way in, its media, and (`make`) what the person is called there. @typedef {{ url: string, env: Record<string, string>, shelf: Shelf, name: string }} Place */
/** @typedef {(url: string, o?: { footage?: string }) => Promise<Place>} FindPlace */

/** @param {string} url @param {{ make?: boolean, footage?: string }} [o] `make`: a repository is made when the person has none there; `footage`: the folder its media goes through @returns {Promise<Place>} */
export async function placeOf(url, { make = false, footage } = {}) {
  const shelf = folderShelf(footage, basename(url).replace(/\.git$/, ''));
  const repo = githubRepo(url);
  if (repo) {
    const token = await githubToken();
    if (!token) throw signedOut();
    const { name } = await readyRepo({ repo, token, make });
    /* the key in git's surroundings, not among its arguments, which other programs can read */
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` };
    return { url: `https://github.com/${repo}.git`, env, shelf, name };
  }
  /* a folder: for tests, which reach no network */
  if (process.env.OPENFILM_SYNC_FOLDERS === '1' && isAbsolute(url)) return { url, env: {}, shelf, name: '' };
  throw new HistoryError('a film is shared in a repository on GitHub: https://github.com/<owner>/<name>', 400, 'address');
}

/** The address a film called `name` would be shared at: a repository of the person's own. @param {string} name */
export async function addressFor(name) {
  if (process.env.OPENFILM_SYNC_FOLDERS === '1') return '';
  const token = await githubToken();
  if (!token) throw signedOut();
  const clean = name.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'film';
  return `https://github.com/${await loginOf(token)}/${clean}`;
}

/** Git, on the project's history, with none of the person's hooks or housekeeping. @param {string} gitDir @param {string[]} args @param {Record<string, string>} env @returns {Promise<{ ok: boolean, out: string, err: string }>} */
function git(gitDir, args, env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  return new Promise((done, fail) => {
    execFile('git', ['--git-dir', gitDir, '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'credential.helper=',
      '-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=60', ...args], {
      windowsHide: true, maxBuffer: 8 << 20,
      env: { ...clean, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: process.env.OPENFILM_SYNC_FOLDERS === '1' ? 'https:file' : 'https', LC_ALL: 'C', ...env },
    }, (e, out, err) => {
      if (/** @type {any} */ (e)?.code === 'ENOENT') fail(new HistoryError('Studio needs git to share a film: install git, then try again', 500, 'git'));
      else done({ ok: !e, out, err });
    });
  });
}

/** What git could not do, as the person is told it. @param {string} err */
function gitTrouble(err) {
  if (/authentication failed|could not read username|permission denied|\b40[134]\b|repository not found|does not appear to be a git repository/i.test(err)) return refused();
  if (/no space left/i.test(err)) return noRoom(0, 0);
  if (/could not resolve|unable to access|failed to connect|timed out|connection|early eof|hung up|rpc failed|too slow/i.test(err)) return offline();
  return new HistoryError(`git: ${err.trim().split('\n').at(-1)?.slice(0, 300) ?? ''}`, 502, 'git-failed');
}

/* ── the steps ───────────────────────────────────────────────────────────── */

/** What the folder holds, as a version on main: → the newest, null: there is nothing yet. @param {string} root */
const keepOurs = (root) => acting(root, async (repo, progress) => {
  const { ref, commit: head } = await headOf(repo);
  const lost = await lostNow(repo, head);
  if (lost.length) throw new HistoryError(`${lost.join(', ')} is missing: restore it first`, 409, 'lost');
  const { changes } = await folderNow(repo, head, progress);
  const saved = changes.length ? await commitFolder(repo, 'sync', '', { changes, progress }) : null;
  if (saved || ref || !head) return saved ?? head;
  /* a version checked out on its own: the one a sync that was stopped had just put there, or an older one looked at */
  const main = await repo.store.ref('refs/heads/main');
  if (main && !(await repo.store.isAncestor(main, head))) throw new HistoryError('an older version is shown: go to the newest one, or change this one, first', 409, 'older');
  await repo.store.setRef('refs/heads/main', head, { was: main, message: 'sync: taken up again' });
  await repo.store.setHead({ ref: 'refs/heads/main' }, 'sync: taken up again');
  return head;
});

/** The shared film's newest version, brought here with those before it: → its id; null: nothing is shared yet. @param {string} root @param {Place} place */
async function fetchTheirs(root, { url, env }) {
  const gitDir = historyDir(root);
  const said = await git(gitDir, ['ls-remote', url, BRANCH], env);
  if (!said.ok) throw gitTrouble(said.err);
  const tip = /^([0-9a-f]{40})\t/m.exec(said.out)?.[1] ?? null;
  const repo = asItIs(root);
  if (!repo) return null;
  if (!tip) {
    if (await repo.store.ref(SHARED)) throw new HistoryError('the shared film is not there any more', 410, 'gone');
    return null;
  }
  if (await repo.store.ref(INCOMING) !== tip) {
    const got = await git(gitDir, ['-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', url, `+${BRANCH}:${INCOMING}`], env);
    if (!got.ok) throw gitTrouble(got.err);
  }
  /* what is there now: someone may have sent more between the two */
  return repo.store.ref(INCOMING);
}

/** The versions in `tip` that are not in `known`. @param {Repo} repo @param {string | null} tip @param {string | null} known */
async function newIn(repo, tip, known) {
  if (!tip) return [];
  const had = known ? await repo.store.reach([known]) : new Map();
  return [...(await repo.store.reach([tip])).values()].filter((c) => !had.has(c.oid));
}

/** The media `commits` name, each once: → where it is in them. @param {Repo} repo @param {import('./git-store.mjs').Commit[]} commits @returns {Promise<Map<string, Media & { path: string }>>} */
async function mediaIn(repo, commits) {
  const out = new Map();
  for (const c of commits) for (const [path, { media }] of await readVersion(repo, c.oid)) if (media && !out.has(media.sha256)) out.set(media.sha256, { ...media, path });
  return out;
}

/** Whether what a version links to is in the shared folder, where the others have it too. @param {import('./history-store.mjs').Place} place @param {string | undefined} footage */
const reached = (place, footage) => Boolean(footage) && [place.to, place.link.to].every((to) => within(/** @type {string} */ (footage), to));

/** How far the media is, in bytes. @param {Progress | undefined} progress @param {'get' | 'send'} phase @param {number} total */
function counted(progress, phase, total) {
  let done = 0, told = 0;
  return (/** @type {number} */ n) => {
    done += n;
    if (done < total && Date.now() - told < 200) return;
    told = Date.now();
    progress?.({ phase, done, total });
  };
}

/**
 * Their versions' media, here and whole. What the newest names has to be; an older version's that is nowhere is that
 * version's loss alone. Footage they linked is looked for where it is. @param {string} root @param {Shelf} shelf @param {{ theirs: string, known: string | null, footage?: string }} o @param {Progress} [progress]
 */
async function bringMedia(root, shelf, { theirs, known, footage }, progress) {
  const repo = /** @type {Repo} */ (asItIs(root));
  const wanted = await mediaIn(repo, await newIn(repo, theirs, known));
  const newest = await readVersion(repo, theirs), had = known ? await readVersion(repo, known) : new Map();
  /** @type {string[]} */
  const apart = [];
  for (const [path, e] of newest) if (e.place && !alike(e, had.get(path)) && !(reached(e.place, footage) && (await stat(e.place.to).catch(() => null))?.size === e.place.size)) apart.push(path);
  if (apart.length) throw new HistoryError('footage linked from the shared disk is not found on this computer', 409, 'footage-apart', { files: apart });
  const now = new Set([...newest.values()].flatMap((e) => (e.media ? [e.media.sha256] : [])));
  for (const name of await readdir(repo.media.dir).catch(() => /** @type {string[]} */ ([]))) if (name.startsWith('incoming-')) await rm(join(repo.media.dir, name), { force: true });
  /** @type {(Media & { path: string })[]} */
  const missing = [];
  for (const media of wanted.values()) if (!(await repo.media.has(media))) missing.push(media);
  if (!missing.length) return;
  const there = await shelf.list();
  const nowhere = missing.filter((m) => now.has(m.sha256) && !there.has(m.sha256));
  if (nowhere.length) throw new HistoryError('media of the shared film has not arrived there', 409, 'missing-media', { files: nowhere.map((m) => m.path) });
  const coming = missing.filter((m) => there.has(m.sha256));
  const needs = coming.reduce((sum, m) => sum + m.size, 0), free = await disk.free(root);
  if (needs + 500e6 > free) throw noRoom(needs, free);
  const count = counted(progress, 'get', needs);
  await mkdir(repo.media.dir, { recursive: true });
  await eachLimited(coming, MOVING, async (media) => {
    const tmp = join(repo.media.dir, `incoming-${media.sha256}`);
    try { await shelf.get(media, tmp, count); await rename(tmp, repo.media.path(media.sha256)); }
    catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      if (isFull(e)) throw noRoom(needs, free);
      throw e;
    }
  });
}

/** Our versions' media, there and whole: what the newest names is looked for there each time, so one lost there is sent again. @param {string} root @param {Shelf} shelf @param {{ ours: string, known: string | null, footage?: string }} o @param {Progress} [progress] */
async function sendMedia(root, shelf, { ours, known, footage }, progress) {
  const repo = /** @type {Repo} */ (asItIs(root));
  const linked = [...await readVersion(repo, ours)].filter(([, e]) => e.place && !reached(e.place, footage)).map(([path]) => path);
  if (linked.length) throw new HistoryError('some footage is linked from a place the others do not reach', 409, 'linked', { files: linked });
  const tip = /** @type {import('./git-store.mjs').Commit} */ (await repo.store.commit(ours));
  const now = await mediaIn(repo, [tip]), wanted = new Map([...await mediaIn(repo, await newIn(repo, ours, known)), ...now]);
  if (!wanted.size) return;
  const theirs = known ? /** @type {import('./git-store.mjs').Commit} */ (await repo.store.commit(known)) : null, had = theirs ? await mediaIn(repo, [theirs]) : new Map();
  const there = await shelf.list().catch((e) => {
    /* the disk is not there, and nothing is for it: the edits go all the same */
    if (e.code === 'footage-away' && [...wanted.keys()].every((sha) => had.has(sha))) return null;
    throw e;
  });
  if (!there) return;
  const going = [...wanted.values()].filter((m) => there.get(m.sha256) !== m.size);
  /** @type {{ media: Media & { path: string }, from: string }[]} */
  const send = [];
  /** @type {string[]} */
  const lost = [];
  for (const media of going) {
    if (await repo.media.has(media)) { send.push({ media, from: repo.media.path(media.sha256) }); continue; }
    const st = await repo.hashes.stat(media.path);
    if (st && await repo.hashes.sha256(media.path, st) === media.sha256) send.push({ media, from: join(root, media.path) });
    else if (now.has(media.sha256)) lost.push(media.path);
  }
  if (lost.length) throw new HistoryError('media of the film is not here to send', 409, 'unkept-media', { files: lost });
  const count = counted(progress, 'send', send.reduce((sum, { media }) => sum + media.size, 0));
  await eachLimited(send, MOVING, ({ media, from }) => shelf.send(media, from, count));
}

/* ── two people's work, joined ───────────────────────────────────────────── */

const alike = (/** @type {{ oid: string } | undefined} */ a, /** @type {{ oid: string } | undefined} */ b) => a?.oid === b?.oid;
const READS = /\.(html?|css|[cm]?js|json|svg)$/i;

/**
 * Both sides' changes since `base`, file by file: what one side changed is as that side has it. A file both changed is
 * joined by what it is of when that is Studio's own state, as `choices` say when they are of these very two, and else a clash.
 * @param {Repo} repo @param {{ base: Version, ours: Version, theirs: Version, choices: Choice[] }} o @returns {Promise<{ joined: Version, clashes: Clash[] }>}
 */
async function join3(repo, { base, ours, theirs, choices }) {
  const hooks = await historyHooks();
  /** @type {Version} */
  const joined = new Map();
  /** @type {Clash[]} */
  const clashes = [];
  /** @type {{ path: string, had: import('./history-store.mjs').Entry, other: Version }[]} files one side deleted and the other left as they were */
  const deleted = [];
  for (const path of [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].sort()) {
    const b = base.get(path), o = ours.get(path), t = theirs.get(path);
    const one = alike(o, t) || alike(t, b) ? { is: o, other: theirs } : alike(o, b) ? { is: t, other: ours } : null;
    if (one) {
      if (one.is) joined.set(path, one.is);
      else if (one.other.has(path) && b) deleted.push({ path, had: b, other: one.other });
      continue;
    }
    if (o && t && !o.media && !t.media) {
      const [was, a, z] = [b ? await textOf(repo, path, b) : null, await textOf(repo, path, o), await textOf(repo, path, t)];
      const text = a != null && z != null ? hooks.map((h) => h.join?.(path, was, a, z)).find((x) => typeof x === 'string') : null;
      if (typeof text === 'string') { joined.set(path, { mode: o.mode, oid: await repo.store.write('blob', text), size: Buffer.byteLength(text) }); continue; }
    }
    const clash = { path, mine: o?.oid ?? null, theirs: t?.oid ?? null };
    const choice = choices.find((c) => c.path === path && c.mine === clash.mine && c.theirs === clash.theirs);
    const kept = choice?.keep === 'mine' ? o : t;
    if (!choice) clashes.push(clash);
    else if (kept) joined.set(path, kept);
  }
  /* a file one side does not use any more, that the other's new work names, stays */
  for (const { path, had, other } of deleted) {
    const names = [basename(path), encodeURIComponent(basename(path))];
    for (const [at, entry] of joined) {
      if (!READS.test(at) || !alike(other.get(at), entry) || alike(base.get(at), entry)) continue;
      const text = await textOf(repo, at, entry);
      if (text && names.some((name) => text.includes(name))) { joined.set(path, had); break; }
    }
  }
  return { joined, clashes };
}

/** Files as the person knows them: the timelines they are of, each once. @param {Repo} repo @param {Iterable<string>} paths @param {Version} version */
async function partsOf(repo, paths, version) {
  const hooks = await historyHooks();
  /** @type {Map<string, string | null>} */
  const texts = new Map();
  for (const path of version.keys()) if (path.startsWith('.openfilm/') && path.endsWith('.json')) texts.set(path, await textOf(repo, path, /** @type {any} */ (version.get(path))));
  /** @type {Map<string, { key: string, name: string, files: string[], folder?: string }>} */
  const out = new Map();
  for (const path of paths) {
    const ours = hooks.map((h) => h.part?.(path, (at) => texts.get(at) ?? null)).find((p) => p);
    const part = ours ? { ...ours, folder: ours.key } : { key: path, name: path };
    const known = out.get(part.key);
    if (known) known.files.push(path); else out.set(part.key, { ...part, files: [path] });
  }
  return [...out.values()];
}

/** Who last changed any of `files` in the versions of `theirs` we do not have. @param {Repo} repo @param {string} theirs @param {string | null} known @param {string[]} files */
async function changedBy(repo, theirs, known, files) {
  for (const c of (await newIn(repo, theirs, known)).filter((x) => x.parents.length < 2).sort((a, b) => b.at - a.at)) {
    const now = await readVersion(repo, c.oid), was = c.parents[0] ? await readVersion(repo, c.parents[0]) : new Map();
    if (files.some((path) => !alike(now.get(path), was.get(path)))) return c.by;
  }
  return '';
}

/**
 * Their work taken into the folder: → `ours` as it is then, what there is to ask, or `again`: the folder changed
 * meanwhile. Nothing of the folder is touched unless all of it can be.
 * @param {string} root @param {{ ours: string | null, theirs: string | null, choices: Choice[], back?: string, replacing?: () => void }} o @param {Progress} [onProgress]
 * @returns {Promise<{ ours: string, got: number, before: string | null } | { again: true } | Clashed | { back: string, parts: string[] }>}
 */
const takeIn = (root, { ours, theirs, choices, back, replacing }, onProgress) => acting(root, async (repo, progress) => {
  const { store } = repo;
  const { commit: head } = await headOf(repo);
  if (head !== ours || (await folderNow(repo, head)).changes.length) return { again: true };
  if (!theirs) return ours ? { ours, got: 0, before: null } : { again: true };
  let base = await store.ref(SHARED);
  if (base && !(await store.isAncestor(base, theirs))) throw new HistoryError('the shared film was written over by something else', 409, 'rewritten');
  const from = ours ? await store.reach([ours]) : new Map();
  /* where they were joined before, when it is not noted: the newest version both have */
  if (!base && ours) base = [...(await store.reach([theirs])).values()].filter((c) => from.has(c.oid)).sort((a, b) => b.at - a.at)[0]?.oid ?? null;
  if (ours && !base) throw new HistoryError('another film is shared there', 409, 'unrelated');
  if (from.has(theirs)) { await store.setRef(SHARED, theirs); return { ours: /** @type {string} */ (ours), got: 0, before: null }; }

  let to = theirs;
  if (ours && !(await store.isAncestor(ours, theirs))) {
    const sides = { base: await readVersion(repo, /** @type {string} */ (base)), ours: await readVersion(repo, ours), theirs: await readVersion(repo, theirs) };
    if (!from.has(/** @type {string} */ (base)) && back !== base) {
      const undone = [...new Set([...sides.base.keys(), ...sides.ours.keys()])].filter((path) => !alike(sides.base.get(path), sides.ours.get(path)));
      if (undone.length) return { back: /** @type {string} */ (base), parts: (await partsOf(repo, undone, sides.base)).map((p) => p.name) };
    }
    const { joined, clashes } = await join3(repo, { ...sides, choices });
    if (clashes.length) {
      const parts = await partsOf(repo, clashes.map((c) => c.path), sides.ours);
      return { mine: ours, theirs, conflicts: await Promise.all(parts.map(async ({ key, name, files, folder }) => {
        const its = clashes.filter((c) => files.includes(c.path));
        return { key, name, by: await changedBy(repo, theirs, base, files), files: its, ...(folder === undefined ? {} : { folder }),
          ...(its.every((c) => c.mine === null) ? { gone: /** @type {const} */ ('mine') } : its.every((c) => c.theirs === null) ? { gone: /** @type {const} */ ('theirs') } : {}) };
      })) };
    }
    const tree = await writeTree(repo, joined);
    const changed = [...joined].filter(([path, entry]) => !alike(entry, sides.ours.get(path))).length + [...sides.ours.keys()].filter((path) => !joined.has(path)).length;
    to = await store.writeCommit({ tree, parents: [ours, theirs], message: messageOf('joined', '', { files: changed }), by: (await readSharing(repo.gitDir))?.name });
    await readTree(repo, tree);
  }
  /* a take under a name of theirs that no version of ours holds is kept first, as when going back */
  const { before, ...now } = await keptFirst(repo, ours, to, { progress });
  const done = await bringBack(repo, { ...now, to, head: { commit: to }, replacing, progress });
  if (done.missing?.length || done.failed?.length) {
    /* a file that could not be written would be sent as our change of theirs: the film goes back as it was */
    if (ours) await bringBack(repo, { from: [to], to: ours, holds: [...(await readVersion(repo, to)).keys()], head: { ref: 'refs/heads/main' }, replacing, progress });
    throw new HistoryError('some files could not be written', 409, 'unwritten', { files: [...(done.missing ?? []), ...(done.failed ?? []).map((/** @type {any} */ f) => f.path ?? f)] });
  }
  await store.setRef('refs/heads/main', to, { was: ours, message: 'sync' });
  await store.setHead({ ref: 'refs/heads/main' }, 'sync');
  const sharing = await readSharing(repo.gitDir);
  if (sharing && ours) await writeSharing(repo.gitDir, { ...sharing, last: { to, from: before ?? ours, ours, base } });
  await store.setRef(SHARED, theirs);
  return { ours: to, got: (await newIn(repo, theirs, ours)).filter((c) => kindOf(c).kind !== 'joined').length, before: ours && (before ?? ours) };
}, { onProgress });

/* ── what the person does ────────────────────────────────────────────────── */

/** One sync at a time in a project. @type {Set<string>} */
const syncing = new Set();
/** @template T @param {string} root @param {() => Promise<T>} job @returns {Promise<T>} */
async function alone(root, job) {
  if (syncing.has(root)) throw new HistoryError('a sync is under way', 409, 'busy');
  syncing.add(root);
  try { return await job(); } finally { syncing.delete(root); }
}

/** The project's sharing, or an error. @param {string} root */
async function sharingOf(root) {
  const sharing = existsSync(historyDir(root)) ? await readSharing(historyDir(root)) : null;
  if (!sharing) throw new HistoryError('this film is not shared', 409, 'unshared');
  return sharing;
}

/**
 * This film and the shared one, made the same: theirs taken in, ours sent. `choices`: what to keep of what both changed,
 * as asked before; `back`: that it may take everyone back, as asked before. `settle`, `replacing`: as going back to a
 * version has them (server.mjs `putBack`).
 * @param {string} root @param {{ choices?: Choice[], back?: string, settle?: () => Promise<void>, replacing?: () => void, onProgress?: Progress, place?: FindPlace }} [o] @returns {Promise<Synced>}
 */
export function sync(root, { choices = [], back, settle, replacing, onProgress, place = placeOf } = {}) {
  return alone(root, async () => {
    const { url, footage } = await sharingOf(root);
    const there = await place(url, { footage });
    let got = 0, before = /** @type {string | null} */ (null);
    for (let turn = 0; turn < 5; turn += 1) {
      await settle?.();
      const ours = await keepOurs(root);
      const theirs = await fetchTheirs(root, there);
      if (!ours && !theirs) throw new HistoryError('there is nothing to share yet', 409, 'nothing');
      if (theirs) await bringMedia(root, there.shelf, { theirs, known: ours, footage }, onProgress);
      const taken = await takeIn(root, { ours, theirs, choices, back, replacing }, onProgress);
      if ('again' in taken) continue;
      if (!('ours' in taken)) return taken;
      got += taken.got;
      before ??= taken.before;
      await sendMedia(root, there.shelf, { ours: taken.ours, known: theirs, footage }, onProgress);
      if (taken.ours === theirs) return { sent: 0, got, before };
      const pushed = await git(historyDir(root), ['push', '--quiet', '--porcelain', there.url, `${taken.ours}:${BRANCH}`], there.env);
      if (!pushed.ok) {
        /* someone sent theirs meanwhile: theirs is taken in first */
        if (/\[(remote )?rejected\]|fetch first|non-fast-forward|cannot lock ref/i.test(`${pushed.out}${pushed.err}`)) continue;
        throw gitTrouble(pushed.err || pushed.out);
      }
      return acting(root, async (repo) => {
        const sent = (await newIn(repo, taken.ours, theirs)).filter((c) => kindOf(c).kind !== 'joined').length;
        await repo.store.setRef(SHARED, taken.ours);
        await repo.store.setRef(INCOMING, taken.ours);
        return { sent, got, before };
      });
    }
    throw new HistoryError('the film keeps changing: try again in a moment', 409, 'busy');
  });
}

/**
 * The last sync taken back in this folder: the film as it was before it. The shared film stays, and the next sync brings
 * it again. Only while nothing was saved since. @param {string} root @param {{ replacing?: () => void, onProgress?: Progress }} [o]
 */
export const undoSync = (root, { replacing, onProgress } = {}) => alone(root, () => acting(root, async (repo, progress) => {
  const { store } = repo, sharing = await sharingOf(root), { commit: head } = await headOf(repo), last = sharing.last;
  if (!last || last.to !== head) throw new HistoryError('there is no sync to take back', 409, 'nothing');
  const { before, ...now } = await keptFirst(repo, head, last.from, { progress });
  const done = await bringBack(repo, { ...now, to: last.from, head: { commit: last.from }, replacing, progress });
  await store.setRef(`refs/openfilm/kept/${head}`, head);
  await store.setRef('refs/heads/main', last.from, { was: head, message: 'sync: taken back' });
  await store.setHead({ ref: 'refs/heads/main' }, 'sync: taken back');
  /* what both sides started from: our version before it, once the shared film has that; else what it was */
  const base = await store.ref(SHARED) === head ? last.ours : last.base;
  if (base) await store.setRef(SHARED, base); else await store.deleteRefs([SHARED]);
  await writeSharing(repo.gitDir, { ...sharing, last: undefined });
  return { ...done, before };
}, { onProgress }));

/** A person's name as versions carry it. @param {unknown} name */
export const personName = (name) => String(name ?? '').replace(/[<>\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/**
 * Share this project at `url`, or, with no `url`, share it no more (what is there stays there). `name`: whose work its
 * versions are, for the others: what the person is called on GitHub, unless told. `footage`: the folder on a shared disk
 * its media goes through, as this computer has it.
 * @param {string} root @param {{ url: string | null, name?: string, footage?: string }} o
 */
export async function shareAt(root, { url, name, footage }) {
  const address = url && githubRepo(url) ? `https://github.com/${githubRepo(url)}` : url;
  const folder = address ? await footageFolder(footage, root) : undefined;
  const place = address ? await placeOf(address, { make: true }) : null;
  const who = personName(name || place?.name);
  return alone(root, () => acting(root, async (repo) => {
    const was = await readSharing(repo.gitDir);
    /* another place: what was shared with the one before says nothing of it */
    if (was && was.url !== address) await repo.store.deleteRefs([SHARED, INCOMING]);
    await writeSharing(repo.gitDir, address ? { url: address, name: who, footage: folder } : null);
    return { url: address ?? null, name: who };
  }));
}

/** Another folder for the footage of a film that is shared: the disk is elsewhere now. @param {string} root @param {unknown} folder */
export const footageAt = (root, folder) => alone(root, () => acting(root, async (repo) => {
  const sharing = await sharingOf(root);
  await writeSharing(repo.gitDir, { ...sharing, footage: await footageFolder(folder, root) });
}));

/**
 * How this film and the shared one stand: versions to send and to get (`look`: asked there now, else as last seen), and
 * whether the last sync can be taken back; null: not shared. `from`: whose the versions to get are.
 * @param {string} root @param {{ look?: boolean, place?: FindPlace }} [o]
 * @returns {Promise<{ url: string, name: string, footage?: string, send: number, get: number, from: string[], undo: boolean } | null>}
 */
export async function sharingStatus(root, { look = false, place = placeOf } = {}) {
  const sharing = existsSync(historyDir(root)) ? await readSharing(historyDir(root)) : null;
  if (!sharing) return null;
  if (look && !syncing.has(root)) {
    /* every page of the film asks: those that ask at once share an answer */
    const asked = looking.get(root) ?? place(sharing.url).then((there) => fetchTheirs(root, there)).finally(() => looking.delete(root));
    looking.set(root, asked);
    await asked;
  }
  return reading(root, async (repo) => {
    const { commit: head } = await headOf(repo), theirs = await repo.store.ref(INCOMING), shared = await repo.store.ref(SHARED);
    const work = async (/** @type {string | null} */ tip, /** @type {string | null} */ known) => (await newIn(repo, tip, known)).filter((c) => kindOf(c).kind !== 'joined');
    const come = await work(theirs, shared);
    return {
      url: sharing.url, name: sharing.name, footage: sharing.footage, send: (await work(head, shared)).length, get: come.length,
      from: [...new Set(come.map((c) => c.by).filter((by) => by))], undo: Boolean(sharing.last && sharing.last.to === head),
    };
  });
}

/** @type {Map<string, Promise<unknown>>} the projects whose shared film is being looked at */
const looking = new Map();

/** Who can open the shared film, one more let in or taken out first (history-shelf.mjs peopleOf). @param {string} root @param {{ find?: string, add?: string, remove?: string }} [o] */
export async function filmPeople(root, o = {}) {
  const repo = githubRepo((await sharingOf(root)).url);
  if (!repo) return { people: [], owner: false };
  const token = await githubToken();
  if (!token) throw signedOut();
  return peopleOf({ repo, token, ...o });
}

/** About how much sharing the film copies to the shared disk, in bytes: what a version of it holds now but big footage linked from a disk, and media only older versions name. @param {string} root */
export async function sizeToSend(root) {
  const holds = await versionFiles(root);
  const { dev } = await stat(root, { bigint: true });
  let bytes = 0;
  for (const [path, size] of holds) {
    const st = size >= disk.big ? await stat(join(root, path), { bigint: true }).catch(() => null) : null;
    if (!st || !disk.apart(st, dev)) bytes += size;
  }
  if (!existsSync(historyDir(root))) return bytes;
  await reading(root, async (repo) => {
    const { commit: head } = await headOf(repo);
    for (const { path, size } of (await mediaIn(repo, await newIn(repo, head, null))).values()) if (holds.get(path) !== size) bytes += size;
  });
  return bytes;
}

/** Whether a film is shared at `url`; any trouble in finding out is a no. @param {string} url */
export async function isShared(url) {
  const place = await placeOf(url).catch(() => null);
  if (!place) return false;
  const said = await git(process.cwd(), ['ls-remote', place.url, BRANCH], place.env).catch(() => null);
  return Boolean(said?.ok && said.out.trim());
}

/** A shared film brought into the empty folder of a new project. @param {string} root @param {{ url: string, name?: string, footage?: string, onProgress?: Progress, place?: FindPlace }} o */
export async function openShared(root, { url, name, footage, onProgress, place }) {
  await shareAt(root, { url, name, footage });
  return sync(root, { onProgress, ...(place ? { place } : {}) });
}
