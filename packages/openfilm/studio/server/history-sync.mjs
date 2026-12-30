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
 *   nothing is guessed  two people's work is joined file by file, never inside one (history-join.mjs): a timeline both
 *                       changed is asked about (`conflicts`). A film's clips say when they start, so lines of two edits
 *                       put together can read well and play wrong. Only Studio's own state (markers, names of timelines) is
 *                       joined within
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
import { basename, isAbsolute, join, posix, relative, sep } from 'node:path';
import { mediaReferences } from '../../src/media-links.mjs';
import { within } from './browse.mjs';
import { eachLimited } from './clone.mjs';
import { noteFootage, readSharing, writeSharing } from './history-records.mjs';
import { acting, asItIs, historyDir, ownHistory, reading } from './history-open.mjs';
import { bringBack } from './history-restore.mjs';
import { SHARED, commitFolder, differences, folderNow, headOf, keptFirst, kindOf, lostNow, messageOf } from './history.mjs';
import { githubToken } from './github-account.mjs';
import { versionFiles } from './history-files.mjs';
import { folderShelf, footageFolder, loginOf, offline, peopleOf, readyRepo, refused } from './history-shelf.mjs';
import { folderView } from './history-view.mjs';
import { alike, joinVersions, timelinesOf } from './history-join.mjs';
import { HistoryError, disk, isFull, lookAt, noRoom, putLink, readTree, readVersion, saidNow, versionView, writeTree } from './history-store.mjs';
import { historyHooks } from './plugin-hooks.mjs';

/** @typedef {import('./history-store.mjs').Repo} Repo @typedef {import('./history-store.mjs').Version} Version @typedef {import('./history-shelf.mjs').Shelf} Shelf */
/** @typedef {import('./history-shelf.mjs').Media} Media @typedef {import('./history-store.mjs').Progress} Progress */
/** @typedef {import('./history-join.mjs').Conflict} Conflict @typedef {import('./history-join.mjs').Choice} Choice @typedef {import('./history-join.mjs').Renamed} Renamed */
/**
 * @typedef {{ sent: number, got: number, before: string | null, renamed?: Renamed[] } | Clashed | { back: string, parts: string[] }} Synced
 *   `sent`, `got`: how many versions; `before`: the version to go back to for the film as it was, when it changed;
 *   `renamed`: what was added here under a name someone else's new thing has, and got another
 * @typedef {{ conflicts: Conflict[], mine: string, theirs: string }} Clashed   what to ask, and the two versions it is about
 */

/** The shared film's branch: a repository's other branches are nothing of ours. */
const BRANCH = 'refs/heads/openfilm';
/** The shared film as it was last looked at. */
const INCOMING = 'refs/openfilm/incoming';
const MOVING = 3;
/** What the shared film's versions are to be read as. One that says more (`Openfilm-Format: 2`) is a later Studio's. */
const FORMAT = 1;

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

/** Git, on the history of the project at `root`: only while its settings are Studio's own, as others could have it run a program. @param {string} root @param {string[]} args @param {Record<string, string>} env */
function gitIn(root, args, env) {
  if (!ownHistory(historyDir(root))) throw new HistoryError('something else changed the settings of this project\'s version history', 409, 'git-failed');
  return git(historyDir(root), args, env);
}

/**
 * Refuses to go on without a file the film still uses that `commits` have and the folder has no more: it would go from
 * everyone's. Named by a film or a page, that is; one a name made at run time could mean may be meant to go.
 * @param {Repo} repo @param {Map<string, number>} holds @param {(string | null)[]} commits
 */
async function noneGone(repo, holds, commits) {
  const folder = folderView(repo.root);
  for (const from of commits) {
    /** @type {Version} */
    const gone = new Map();
    for (const [path, entry] of from ? await readVersion(repo, from) : []) {
      if (holds.has(path)) continue;
      const { st, away } = await lookAt(repo, path);
      if (!st && !away) gone.set(path, entry);
    }
    if (!gone.size) continue;
    const view = { ...versionView(repo, gone, folder), list: folder.list };
    /** @type {Set<string>} */
    const files = new Set();
    for (const h of await historyHooks()) for (const used of (await h.uses?.(view, holds.keys()))?.values() ?? []) for (const path of used) if (gone.has(path)) files.add(path);
    if (files.size) throw new HistoryError(`the film uses ${[...files].join(', ')}, no longer in its folder`, 409, 'files-gone', { files: [...files], from });
  }
}

/** What the folder holds, as a version on main: → the newest, null: there is nothing yet. @param {string} root */
const keepOurs = (root) => acting(root, async (repo, progress) => {
  const { ref, commit: head } = await headOf(repo);
  const lost = await lostNow(repo, head);
  if (lost.length) throw new HistoryError(`${lost.join(', ')} is missing: restore it first`, 409, 'lost');
  const { holds, changes } = await folderNow(repo, head, progress);
  await noneGone(repo, holds, [head, await repo.store.ref(SHARED)]);
  /* from before its footage's folder was chosen, a version says where that is as only this computer names it */
  const apart = head ? [...(await readVersion(repo, head)).values()].some((e) => !saidNow(repo, e)) : false;
  const saved = changes.length || apart ? await commitFolder(repo, 'sync', '', { changes, progress }) : null;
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
  const said = await gitIn(root, ['ls-remote', url, BRANCH], env);
  if (!said.ok) throw gitTrouble(said.err);
  const tip = /^([0-9a-f]{40})\t/m.exec(said.out)?.[1] ?? null;
  const repo = asItIs(root);
  if (!repo) return null;
  if (!tip) {
    if (await repo.store.ref(SHARED)) throw new HistoryError('the shared film is not there any more', 410, 'gone');
    return null;
  }
  if (await repo.store.ref(INCOMING) !== tip) {
    const got = await gitIn(root, ['-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', url, tip], env);
    if (!got.ok) throw gitTrouble(got.err);
    /* noted here, not by git: stopped in the middle (the power gone), git leaves a lock that it never takes away itself */
    await repo.store.setRef(INCOMING, tip);
  }
  const made = await repo.store.commit(tip);
  if (Number(/^Openfilm-Format: (\d+)$/m.exec(made?.body ?? '')?.[1] ?? 0) > FORMAT) throw new HistoryError('a newer OpenFilm made the shared film: update OpenFilm to use it', 409, 'newer');
  return tip;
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
  const newest = await readVersion(repo, theirs);
  const had = await Promise.all([known, await repo.store.ref(SHARED)].map(async (id) => (id ? readVersion(repo, id) : new Map())));
  /** @type {string[]} */
  const apart = [];
  /* only what is new here: what was moved, replaced or cleared away on the disk since is as it is for everyone */
  for (const [path, e] of newest) if (e.place && !had.some((was) => alike(e, was.get(path))) && !(reached(e.place, footage) && (await stat(e.place.to).catch(() => null))?.isFile())) apart.push(path);
  if (apart.length) throw new HistoryError('footage linked from the shared disk is not found on this computer', 409, 'footage-apart', { files: apart });
  const now = new Set([...newest.values()].flatMap((e) => (e.media ? [e.media.sha256] : [])));
  for (const name of await readdir(repo.media.dir).catch(() => /** @type {string[]} */ ([]))) if (name.startsWith('incoming-')) await rm(join(repo.media.dir, name), { force: true });
  /** @type {(Media & { path: string })[]} */
  const missing = [];
  for (const media of wanted.values()) if (!(await repo.media.has(media))) missing.push(media);
  if (!missing.length) return;
  const there = await shelf.list();
  const nowhere = missing.filter((m) => now.has(m.sha256) && there.get(m.sha256) !== m.size);
  if (nowhere.length) throw new HistoryError('media of the shared film has not arrived there', 409, 'missing-media', { files: nowhere.map((m) => m.path) });
  const coming = missing.filter((m) => there.get(m.sha256) === m.size);
  const needs = coming.reduce((sum, m) => sum + m.size, 0), free = await disk.free(root);
  if (needs + 500e6 > free) throw noRoom(needs, free);
  const count = counted(progress, 'get', needs);
  await mkdir(repo.media.dir, { recursive: true });
  /** @type {string[]} */
  const damaged = [];
  const get = async (/** @type {Media & { path: string }} */ media, again = false) => {
    const tmp = join(repo.media.dir, `incoming-${media.sha256}`);
    try { await shelf.get(media, tmp, count); await rename(tmp, repo.media.path(media.sha256)); }
    catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      if (isFull(e)) throw noRoom(needs, free);
      if (/** @type {any} */ (e).code !== 'damaged-media') throw e;
      if (!again) { await get(media, true); return; }
      /* read twice, and not what it should be: out of the way, for whoever has it whole to send it again */
      await shelf.aside(media);
      if (now.has(media.sha256)) damaged.push(media.path);
    }
  };
  await eachLimited(coming, MOVING, (media) => get(media));
  if (damaged.length) throw new HistoryError('media of the shared film is damaged there', 502, 'damaged-media', { files: damaged });
}

/** Our versions' media, there and whole: what the newest names is looked for there each time, so one lost there is sent again. @param {string} root @param {Shelf} shelf @param {{ ours: string, known: string | null, footage?: string }} o @param {Progress} [progress] */
async function sendMedia(root, shelf, { ours, known, footage }, progress) {
  const repo = /** @type {Repo} */ (asItIs(root));
  const sent = known ? await readVersion(repo, known) : new Map();
  const linked = [...await readVersion(repo, ours)].filter(([path, e]) => e.place && !alike(e, sent.get(path)) && !reached(e.place, footage)).map(([path]) => path);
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

/** Who last changed any of `files` in the versions of `theirs` that ours do not come from. @param {Repo} repo @param {string} theirs @param {string} ours @param {string[]} files */
async function changedBy(repo, theirs, ours, files) {
  for (const c of (await newIn(repo, theirs, ours)).filter((x) => x.parents.length < 2).sort((a, b) => b.at - a.at)) {
    const now = await readVersion(repo, c.oid), was = c.parents[0] ? await readVersion(repo, c.parents[0]) : new Map();
    if (files.some((path) => !alike(now.get(path), was.get(path)))) return c.by;
  }
  return '';
}

/**
 * Their work taken into the folder: → `ours` as it is then, what there is to ask, or `again`: the folder changed
 * meanwhile. Nothing of the folder is touched unless all of it can be.
 * @param {string} root @param {{ ours: string | null, theirs: string | null, choices: Choice[], back?: string, replacing?: () => void }} o @param {Progress} [onProgress]
 * @returns {Promise<{ ours: string, got: number, before: string | null, renamed?: Renamed[] } | { again: true } | Clashed | { back: string, parts: string[] }>}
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

  const sharing = await readSharing(repo.gitDir), again = ours ? sharing?.again : undefined;
  let to = theirs;
  /** @type {Renamed[]} */
  const renamed = [];
  const older = ours ? await store.isAncestor(ours, theirs) : true;
  if (ours && (again || !older)) {
    const mine = await readVersion(repo, ours);
    if (!from.has(/** @type {string} */ (base)) && back !== base) {
      const newer = await readVersion(repo, /** @type {string} */ (base));
      const undone = [...new Set([...newer.keys(), ...mine.keys()])].filter((path) => !alike(newer.get(path), mine.get(path)));
      if (undone.length) return { back: /** @type {string} */ (base), parts: (await timelinesOf(repo, undone, newer)).map((p) => p.name) };
    }
    /* what was taken back is done over, with ours as it is now, then what came since is taken in */
    let joined = mine, began = again?.base ?? /** @type {string} */ (base);
    for (const step of [...again?.steps ?? [], { theirs, to: '' }]) {
      const done = await joinVersions(repo, { base: await readVersion(repo, began), ours: joined, theirs: await readVersion(repo, step.theirs), choices, who: sharing?.name });
      if (done.conflicts.length) {
        const shown = joined === mine ? ours : await store.writeCommit({ tree: await writeTree(repo, joined), parents: [ours], message: messageOf('joined', '', { files: 0 }), by: sharing?.name });
        return { mine: shown, theirs: step.theirs, conflicts: await Promise.all(done.conflicts.map(async (c) => {
          const files = c.files.flatMap(({ path }) => (c.folder === undefined || c.folder === c.key ? [path] : [path, posix.join(c.folder, posix.relative(c.key, path))]));
          return { ...c, by: await changedBy(repo, step.theirs, ours, files) };
        })) };
      }
      joined = done.joined;
      renamed.push(...done.renamed);
      began = step.to;
    }
    const tree = await writeTree(repo, joined);
    if (!older || tree !== (await store.commit(theirs))?.tree) {
      const changed = [...new Set([...joined.keys(), ...mine.keys()])].filter((path) => !alike(joined.get(path), mine.get(path)));
      to = await store.writeCommit({ tree, parents: [ours, theirs], message: messageOf('joined', '', { files: changed.length, parts: await timelinesOf(repo, changed, joined) }), by: sharing?.name });
      await readTree(repo, tree);
    }
  }
  /* a take under a name of theirs that no version of ours holds is kept first, as when going back */
  const { before, ...now } = await keptFirst(repo, ours, to, { progress });
  const done = await bringBack(repo, { ...now, to, head: { commit: to }, replacing, progress });
  /* footage that is linked, and is not on the disk as the version says it is: that is so for everyone */
  const target = await readVersion(repo, to), missing = [];
  for (const path of done.missing) { const place = target.get(path)?.place; if (!place || (await lookAt(repo, path)).link?.to.normalize('NFC') !== place.link.to.normalize('NFC')) missing.push(path); }
  if (missing.length || done.failed.length) {
    /* a file that could not be written would be sent as our change of theirs: the film goes back as it was */
    if (ours) await bringBack(repo, { from: [to], to: ours, holds: [...(await readVersion(repo, to)).keys()], head: { ref: 'refs/heads/main' }, replacing, progress });
    throw new HistoryError('some files could not be written', 409, 'unwritten', { files: [...missing, ...done.failed.map((f) => f.path)] });
  }
  await store.setRef('refs/heads/main', to, { was: ours, message: 'sync' });
  await store.setHead({ ref: 'refs/heads/main' }, 'sync');
  if (sharing && ours) await writeSharing(repo.gitDir, { ...sharing, last: { to, from: before ?? ours, ours, base, theirs, again }, again: undefined });
  await store.setRef(SHARED, theirs);
  return { ours: to, got: (await newIn(repo, theirs, ours)).filter((c) => kindOf(c).kind !== 'joined').length, before: ours && (before ?? ours), renamed };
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
    /* a look that is under way reads and writes the same */
    await looking.get(root)?.catch(() => {});
    let got = 0, before = /** @type {string | null} */ (null);
    /** @type {{ renamed?: Renamed[] }} */
    const told = {};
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
      if (taken.renamed?.length) told.renamed = [...told.renamed ?? [], ...taken.renamed];
      await sendMedia(root, there.shelf, { ours: taken.ours, known: theirs, footage }, onProgress);
      if (taken.ours === theirs) return { sent: 0, got, before, ...told };
      const pushed = await gitIn(root, ['push', '--quiet', '--porcelain', there.url, `${taken.ours}:${BRANCH}`], there.env);
      if (!pushed.ok) {
        /* someone sent theirs meanwhile: theirs is taken in first */
        if (/\[(remote )?rejected\]|fetch first|non-fast-forward|cannot lock ref/i.test(`${pushed.out}${pushed.err}`)) continue;
        throw gitTrouble(pushed.err || pushed.out);
      }
      return acting(root, async (repo) => {
        const sent = (await newIn(repo, taken.ours, theirs)).filter((c) => kindOf(c).kind !== 'joined').length;
        await repo.store.setRef(SHARED, taken.ours);
        await repo.store.setRef(INCOMING, taken.ours);
        return { sent, got, before, ...told };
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
  const sent = await store.ref(SHARED) === head, base = sent ? last.ours : last.base, began = last.again?.base ?? last.base;
  const again = sent && began && last.theirs ? { base: began, steps: [...last.again?.steps ?? [], { theirs: last.theirs, to: last.to }] } : last.again;
  if (base) await store.setRef(SHARED, base); else await store.deleteRefs([SHARED]);
  await writeSharing(repo.gitDir, { ...sharing, last: undefined, again });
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
    if (folder) await footageNow(repo, folder);
    return { url: address ?? null, name: who };
  }));
}

/** Another folder for the footage of a film that is shared: the disk is elsewhere now. @param {string} root @param {unknown} folder */
export const footageAt = (root, folder) => alone(root, () => acting(root, async (repo) => {
  const sharing = await sharingOf(root), footage = await footageFolder(folder, root);
  await writeSharing(repo.gitDir, { ...sharing, footage });
  await footageNow(repo, footage);
}));

/** The footage's folder noted, and the film's links to what is in it led there from where it was. @param {Repo} repo @param {string} footage */
async function footageNow(repo, footage) {
  if (footage === repo.footage) return;
  await noteFootage(repo.gitDir, footage);
  if (!repo.footage) return;
  const links = (await readdir(join(repo.root, 'assets'), { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isSymbolicLink()).map((e) => relative(repo.root, join(e.parentPath, e.name)).split(sep).join('/'));
  for (const name of [...links, ...mediaReferences(repo.root).map((r) => r.name)]) {
    const { link } = await lookAt(repo, name);
    const to = link && within(repo.footage, link.to) ? join(footage, relative(repo.footage, link.to)) : null;
    if (link && to && existsSync(to)) await putLink({ ...repo, footage }, { ...link, to }, async () => false);
  }
}

/**
 * How this film and the shared one stand: versions to send and to get (`look`: asked there now, else as last seen), and
 * whether the last sync can be taken back; null: not shared. `from`: whose the versions to get are; `parts`: the timelines
 * they change, by name; `older`: the newest version here, when an older one is what the folder shows (`sync` refuses then).
 * @param {string} root @param {{ look?: boolean, place?: FindPlace }} [o]
 * @returns {Promise<{ url: string, name: string, footage?: string, send: number, get: number, from: string[], parts: string[], undo: boolean, older?: string } | null>}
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
    const { ref, commit: head } = await headOf(repo), theirs = await repo.store.ref(INCOMING), shared = await repo.store.ref(SHARED);
    const main = ref || !head ? null : await repo.store.ref('refs/heads/main');
    const work = async (/** @type {string | null} */ tip, /** @type {string | null} */ known) => (await newIn(repo, tip, known)).filter((c) => kindOf(c).kind !== 'joined');
    const come = await work(theirs, shared);
    return {
      url: sharing.url, name: sharing.name, footage: sharing.footage, send: (await work(head, shared)).length, get: come.length,
      from: [...new Set(come.map((c) => c.by).filter((by) => by))], parts: come.length && theirs ? await partsToGet(repo, shared, theirs) : [], undo: Boolean(sharing.last && sharing.last.to === head),
      ...(main && head && !(await repo.store.isAncestor(main, head)) ? { older: main } : {}),
    };
  });
}

/** @type {Map<string, { of: string, parts: string[] }>} the timelines what waits changes, by project: asked for again and again while it waits */
const waiting = new Map();
/** @param {Repo} repo @param {string | null} shared @param {string} theirs */
async function partsToGet(repo, shared, theirs) {
  const of = `${shared} ${theirs}`, known = waiting.get(repo.gitDir);
  if (known?.of === of) return known.parts;
  const now = await readVersion(repo, theirs);
  const parts = (await timelinesOf(repo, differences(shared ? await readVersion(repo, shared) : new Map(), now).map((c) => c.path), now)).map((p) => p.name);
  waiting.set(repo.gitDir, { of, parts });
  return parts;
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
