// @ts-check
/**
 * Two people's work on one film, joined (history-sync.mjs): three versions in, one out, or what has to be asked. Pure but
 * for the text it writes into the history: nothing of the folder is looked at or touched.
 *
 *   both made one of a name    a timeline, a graphic, a picture that each added under the same name (or one that only a
 *                              capital or an accent tells apart, which most disks take for the same) are two things: ours
 *                              gets a name of its own beside theirs, and what names it is written again (apart)
 *   a timeline moved           making another timeline the main one swaps two films' folders, and a new one may take the
 *                              folder of one deleted: the other's edits follow the timeline they were made in (the
 *                              plugin's `aligned`)
 *   one side changed it        as that side has it
 *   a file still in use        that one side let go of, and the film made of both plays, stays
 *   other footage of a name    one put another take under a name, the other plays what it was: that stays beside it, under
 *                              a name of its own, and the page that plays it says so (besides)
 *   no main timeline left      each deleted the one the other kept as theirs: another is made it (the plugin's `mended`)
 *   both changed it            a clash. One of a timeline, or of what only that timeline uses, is a question about all of
 *                              it: what is kept is then the timeline as that person has it, never half of each
 *   a sync taken back          what was asked then is asked again, whatever was chosen, for the shared film has the answer
 *                              (`undone`)
 */
import { posix } from 'node:path';
import { lowered } from './history-restore.mjs';
import { isMedia, textOf, versionView } from './history-store.mjs';
import { historyHooks } from './plugin-hooks.mjs';
import { ASSETS } from './files.mjs';

/** @typedef {import('./history-store.mjs').Repo} Repo @typedef {import('./history-store.mjs').Version} Version @typedef {import('./history-store.mjs').Entry} Entry */
/** @typedef {{ base: Version, ours: Version, theirs: Version }} Sides */
/**
 * @typedef {{ path: string, mine: string | null, theirs: string | null }} Clash   a file both changed: what each has of it (null: it is gone)
 * @typedef {{ key: string, name: string, by: string, files: Clash[], gone?: 'mine' | 'theirs', folder?: string, mineFolder?: string }} Conflict
 *   a timeline, or a file, both changed: `files`: all that is kept of one or the other with it; `by`: who changed the shared
 *   one; `gone`: the side that deleted it; `folder`, `mineFolder`: where a timeline that shows it is ('': the project's own),
 *   in the shared film and in ours, so both can be watched
 * @typedef {Clash & { keep: 'mine' | 'theirs' }} Choice
 * @typedef {{ from: string, to: string, replaced?: true }} Renamed   what we added under a name they gave to another thing, and what it is called now;
 *   `replaced`: one of us put something else under that name, and what still plays the old one has it under `to`
 * @typedef {{ from: string, to: string, folder: boolean }} Move
 * @typedef {Sides & { moves: Move[], afresh: boolean }} Undone   a sync taken back here, with what it called apart; `afresh`:
 *   theirs is what it was then, so that sync is done over; else theirs has it in it
 */

export const alike = (/** @type {{ oid: string } | undefined} */ a, /** @type {{ oid: string } | undefined} */ b) => a?.oid === b?.oid;
const READS = /\.(html?|css|[cm]?js|json|svg)$/i;
const STUDIO = '.openfilm/';

/** The folders on the way to a file, the outermost first. @param {string} path */
const above = (path) => { const parts = path.split('/'); return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/')); };
const foldersOf = (/** @type {Version} */ version) => new Set([...version.keys()].flatMap(above));
/** Its files and folders, by name. */
const allIn = (/** @type {Version} */ version) => new Set([...version.keys(), ...foldersOf(version)]);

/** A file under another name; footage kept elsewhere by a link of its own. @param {Entry} entry @param {string} path @param {string} to @returns {Entry} */
const as = (entry, path, to) => (entry.place ? { ...entry, place: { ...entry.place, link: entry.place.link.name === path ? { ...entry.place.link, name: to } : { name: to, to: entry.place.to, directory: false } } } : entry);

/** `version` with `moves` done, and everything that names what moved written again. One whose name is taken there stays. @param {Repo} repo @param {Version} version @param {Move[]} moves @returns {Promise<Version>} */
async function moved(repo, version, moves) {
  const inside = foldersOf(version), going = moves.filter(({ from, to }) => (version.has(from) || inside.has(from)) && !version.has(to) && !inside.has(to));
  if (!going.length) return version;
  const there = allIn(version);
  /** @type {Version} */
  const out = new Map();
  for (const [path, entry] of version) {
    const move = going.find(({ from }) => path === from || path.startsWith(`${from}/`)), to = move ? move.to + path.slice(move.from.length) : path;
    const text = READS.test(path) ? await textOf(repo, path, entry) : null, now = text === null ? null : pointed(text, posix.dirname(path), going, there);
    out.set(to, now !== null && now !== text ? await written(repo, now, entry.mode) : to === path ? entry : as(entry, path, to));
  }
  return out;
}

/** A file's text written into the history. @param {Repo} repo @param {string} text @param {string} [mode] @returns {Promise<Entry>} */
const written = async (repo, text, mode = '100644') => ({ mode, oid: await repo.store.write('blob', text), size: Buffer.byteLength(text) });

/* ── both made one of a name ─────────────────────────────────────────────── */

/** How a path may be written in a page, a stylesheet, a script or a film: as it is, or with what an address or an attribute escapes. */
const WRITTEN = [
  (/** @type {string} */ s) => s,
  (/** @type {string} */ s) => s.replace(/[%#?]/g, encodeURIComponent),
  encodeURI,
  (/** @type {string} */ s) => s.split('/').map((part) => encodeURIComponent(part).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)).join('/'),
];
const inAttribute = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * `text`, of a file in `dir`, with what moved named where it is now: by its path from there, or from the project (unless
 * `there`, the names in the project, has one of that name in `dir`: that is meant then). The rest stays byte for byte. ponytail: a name put together while a page runs (`'photo' + n`) is not seen, as when a file is renamed.
 * @param {string} text @param {string} dir @param {Move[]} moves @param {Set<string>} there
 */
function pointed(text, dir, moves, there) {
  /** @type {Map<string, { now: string, folder: boolean }>} */
  const forms = new Map();
  for (const { from, to, folder } of moves) {
    const pairs = dir !== '.' && there.has(`${dir}/${from}`) ? [] : [[from, to]];
    /* all the way up and down again, as a timeline names a compound clip of another's */
    if (dir !== '.') { const up = '../'.repeat(dir.split('/').length); pairs.push([up + from, up + to]); }
    /* within what moved, its files are where they were from one another */
    if (dir !== from && !dir.startsWith(`${from}/`)) pairs.push([posix.relative(dir, from), posix.relative(dir, to)]);
    for (const [was, now] of pairs) {
      for (const lead of was.startsWith('.') ? [''] : ['', './']) {
        for (const form of ['NFC', 'NFD']) for (const as of WRITTEN) for (const wrap of [(/** @type {string} */ s) => s, inAttribute]) forms.set(lead + wrap(as(was.normalize(form))), { now: lead + wrap(as(now.normalize(form))), folder });
      }
    }
  }
  const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const any = [...forms].sort(([a], [b]) => b.length - a.length)
    .map(([was, { folder }]) => escaped(was) + (folder ? '(?=[/"\'`)<\\\\]|&(?:quot|apos|#3[49]);|$)' : '(?![\\p{L}\\p{N}_.%~-])'));
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_./%~@-])(?:${any.join('|')})`, 'gu'), (was) => forms.get(was)?.now ?? was);
}

/**
 * Ours with what we added under a name that is another thing in theirs beside it, under a name of its own (`who`: the
 * person's, which is put after it), and everything of ours that names it written again.
 * @param {Repo} repo @param {Sides & { who: string }} o @returns {Promise<{ ours: Version, renamed: Renamed[], moves: Move[] }>}
 */
async function apart(repo, { base, ours, theirs, who }) {
  const hooks = await historyHooks();
  const inBase = foldersOf(base), inTheirs = foldersOf(theirs), inOurs = foldersOf(ours);
  const said = new Map([...theirs.keys(), ...inTheirs].map((name) => [lowered(name), name]));
  const taken = new Set([...base.keys(), ...inBase, ...ours.keys(), ...inOurs, ...said.values()].map(lowered));
  const mark = who.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  /** @type {Map<string, { from: string, to: string, folder: boolean, n: number, told: boolean }>} */
  const moves = new Map();
  const movedTo = (/** @type {string} */ path) => {
    const move = moves.get(path) ?? moves.get(above(path).find((dir) => moves.has(dir)) ?? '');
    return move ? move.to + path.slice(move.from.length) : path;
  };
  /** `unit` (and, of a file, what goes by its name beside it: a video's subtitles) under the first free name. */
  const give = (/** @type {string} */ unit) => {
    const folder = !ours.has(unit), stem = folder ? unit : unit.replace(/(?<=[^/])\.[^./]*$/, '');
    const all = folder ? [unit] : [unit, ...[...ours.keys()].filter((path) => path !== unit && path.startsWith(`${stem}.`) && !path.slice(stem.length).includes('/') && !base.has(path) && !moves.has(path))];
    for (let n = 1; ; n += 1) {
      const as = `-${[mark, n > 1 || !mark ? n + (mark ? 0 : 1) : ''].filter(Boolean).join('-')}`;
      const to = all.map((path) => stem + as + path.slice(stem.length));
      if (to.some((path) => taken.has(lowered(path)))) continue;
      all.forEach((from, i) => { moves.set(from, { from, to: to[i], folder, n, told: i === 0 }); taken.add(lowered(to[i])); });
      return;
    }
  };
  for (const [path, o] of ours) {
    const t = theirs.get(path), b = base.get(path);
    if (path.startsWith(STUDIO) || alike(o, t) || alike(o, b) || movedTo(path) !== path) continue;
    const dirs = above(path);
    let unit = [...dirs, path].find((name) => {
      const its = said.get(lowered(name));
      return its !== undefined && (its !== name || (name === path ? inTheirs.has(name) : theirs.has(name)));
    });
    /* a folder both had, which they gave other capitals: ours goes with theirs */
    const other = unit === undefined ? undefined : said.get(lowered(unit));
    if (unit && unit !== path && inBase.has(unit) && other && other !== unit && inTheirs.has(other)) { moves.set(unit, { from: unit, to: other, folder: true, n: 1, told: false }); continue; }
    if (!unit) {
      if (!t || b || (o.place && o.place.to === t.place?.to)) continue;
      if (!o.media && !t.media) {
        const [a, z] = [await textOf(repo, path, o), await textOf(repo, path, t)];
        if (a !== null && z !== null && hooks.some((h) => typeof h.join?.(path, null, a, z) === 'string')) continue;
      }
      /* the outermost folder both made that has a name of its own: not one things are only kept in */
      const names = hooks.flatMap((h) => h.folders?.(path) ?? []);
      const keeps = (/** @type {string} */ dir) => dir === ASSETS || names.some((name) => !names.includes(dir) && name.startsWith(`${dir}/`));
      unit = dirs.find((dir) => !inBase.has(dir) && !keeps(dir)) ?? path;
    }
    /* in a folder that is linked, nothing is renamed */
    if (o.place && unit.startsWith(`${o.place.link.name}/`)) continue;
    give(unit);
  }
  if (!moves.size) return { ours, renamed: [], moves: [] };

  const all = [...moves.values()], there = allIn(ours);
  /** @type {Version} */
  const out = new Map();
  for (const [path, entry] of ours) {
    const to = movedTo(path), changed = to !== path || !alike(entry, base.get(path));
    out.set(to, entry.place ? { ...entry, place: { ...entry.place, link: { ...entry.place.link, name: movedTo(entry.place.link.name) } } } : entry);
    const text = changed && READS.test(path) ? await textOf(repo, path, entry) : null;
    let now = text === null ? null : pointed(text, posix.dirname(path), all, there);
    if (now !== null && path.startsWith(STUDIO)) {
      for (const { folder, to: at, n } of all) if (folder) for (const h of hooks) now = h.renamed?.(path, now, at, `(${[who.slice(0, 24).trim(), n > 1 || !mark ? n + (mark ? 0 : 1) : ''].filter(Boolean).join(' ')})`) ?? now;
    }
    if (now !== null && now !== text) out.set(to, await written(repo, now, entry.mode));
  }
  const [was, is] = [await namesIn(repo, ours), await namesIn(repo, out)];
  return {
    ours: out, moves: all.map(({ from, to, folder }) => ({ from, to, folder })),
    renamed: all.filter((m) => m.told).map(({ from, to }) => ({ from: was(from)?.name ?? posix.basename(from), to: is(to)?.name ?? posix.basename(to) })),
  };
}

/* ── the parts of a film, as a person knows them ─────────────────────────── */

/**
 * What tells a timeline by its folder in `version`: its name. Null: that folder is none's.
 * @param {Repo} repo @param {Version} version @returns {Promise<(folder: string) => { key: string, name: string } | null>}
 */
async function namesIn(repo, version) {
  const hooks = await historyHooks();
  /** @type {Map<string, string | null>} */
  const texts = new Map();
  for (const [path, entry] of version) if (path.startsWith(STUDIO) && path.endsWith('.json')) texts.set(path, await textOf(repo, path, entry));
  return (folder) => hooks.map((h) => h.part?.(folder, (at) => texts.get(at) ?? null)).find((p) => p?.key === folder) ?? null;
}

/** The timeline whose own folder a file is in (its folder), or null. @param {import('./plugin-hooks.mjs').HistoryHooks[]} hooks @param {string} path */
const within = (hooks, path) => hooks.map((h) => h.part?.(path, () => null)).find((p) => p)?.key ?? null;

/** Whether a file is a plugin's own state (a timeline's markers), which two people's changes to are joined. @param {import('./plugin-hooks.mjs').HistoryHooks[]} hooks @param {string} path */
const isState = (hooks, path) => hooks.some((h) => h.join && (h.unsaid?.(path) || h.state?.includes(path)));

/** What each timeline of a version is made of, by its folder. @param {Repo} repo @param {Version} version @returns {Promise<Map<string, Set<string>>>} */
async function usesOf(repo, version) {
  /** @type {Map<string, Set<string>>} */
  const out = new Map();
  for (const h of await historyHooks()) for (const [folder, files] of await h.uses?.(versionView(repo, version), version.keys()) ?? []) out.set(folder, new Set([...out.get(folder) ?? [], ...files]));
  return out;
}

/** The timelines of `version` that files are of: in their folder, or used by them (`gone`: it has it no more). @param {Repo} repo @param {Iterable<string>} paths @param {Version} version @returns {Promise<{ folder: string, name: string, gone?: true }[]>} */
export async function timelinesOf(repo, paths, version) {
  const hooks = await historyHooks(), names = await namesIn(repo, version);
  /** @type {Set<string>} */
  const folders = new Set(), loose = [];
  for (const path of paths) { const folder = within(hooks, path); if (folder === null) loose.push(path); else folders.add(folder); }
  if (loose.length) for (const [folder, files] of await usesOf(repo, version)) if (loose.some((path) => files.has(path))) folders.add(folder);
  const there = new Set([...version.keys()].map((path) => within(hooks, path)));
  return [...folders].map((folder) => ({ folder, name: names(folder)?.name ?? posix.basename(folder), ...(there.has(folder) ? {} : { gone: /** @type {const} */ (true) }) }));
}

/* ── joined ──────────────────────────────────────────────────────────────── */

/** A version, to read. @param {Repo} repo @param {Version} version */
const toRead = (repo, version) => ({ paths: [...version.keys()], read: async (/** @type {string} */ path) => textOf(repo, path, version.get(path)) });
/** A version with other texts in it (null: none there), and files of it (`files`) under other names. @param {Repo} repo @param {Version} version @param {Map<string, string | null>} texts @param {Map<string, string>} [files] */
async function withTexts(repo, version, texts, files = new Map()) {
  const out = new Map(version);
  for (const from of files.keys()) out.delete(from);
  for (const [from, to] of files) { const entry = version.get(from); if (entry) out.set(to, as(entry, from, to)); }
  for (const [path, text] of texts) if (text === null) out.delete(path); else out.set(path, await written(repo, text, version.get(path)?.mode));
  return out;
}

/** Versions (what both began with, ours, theirs, and any others) laid out alike, for a timeline made the main one in one of them; `at`: where a timeline is in one as it was. @param {Repo} repo @param {Version[]} versions @returns {Promise<{ laid: Version[], at: (side: number, folder: string) => string }>} */
async function aligned(repo, versions) {
  for (const h of await historyHooks()) {
    const now = await h.aligned?.(versions.map((version) => toRead(repo, version)));
    if (now) return { laid: await Promise.all(versions.map((version, i) => withTexts(repo, version, now.sides[i].texts, now.sides[i].files))), at: now.at };
  }
  return { laid: versions, at: (_side, folder) => folder };
}

/** A free name for `path`, and for what goes by its name beside it: `-2` and on before the ending. @param {string} path @param {(path: string) => boolean} taken */
function freeName(path, taken) {
  for (let n = 2; ; n += 1) { const to = path.replace(/(?<=[^/])(\.[^./]*)?$/, (ext) => `-${n}${ext}`); if (!taken(to)) return to; }
}

/**
 * What a page (a film too) of one side plays that the other put something else under the name of, there still beside it
 * under a name of its own, in `joined`: where that page began to play it when the other did, or is kept as it was
 * (`picked`). Played before by a page that is not asked about, it is replaced, as when one person does it.
 * @param {Repo} repo @param {Sides & { joined: Version, picked: Set<string> }} o @returns {Promise<Renamed[]>}
 */
async function besides(repo, { base, ours, theirs, joined, picked }) {
  const names = new Set([...joined.keys()].map(lowered));
  /** @type {Renamed[]} */
  const told = [];
  for (const [side, other] of [[ours, theirs], [theirs, ours]]) {
    const replaced = [...side].filter(([path, e]) => { const now = joined.get(path); return now && !alike(now, e) && alike(e, base.get(path)) && (e.media || e.place || isMedia(path, e.size ?? 0)); });
    if (!replaced.length) continue;
    /** @type {Map<string, string>} */
    const beside = new Map(), there = allIn(side);
    for (const [page, entry] of [...joined]) {
      if (!READS.test(page) || !alike(entry, side.get(page)) || alike(entry, other.get(page)) || (!picked.has(page) && alike(entry, base.get(page)))) continue;
      const dir = posix.dirname(page), text = await textOf(repo, page, entry), before = picked.has(page) ? null : await textOf(repo, page, base.get(page));
      if (text === null) continue;
      const plays = (/** @type {string | null} */ of, /** @type {string} */ path) => of !== null && pointed(of, dir, [{ from: path, to: `${path}~`, folder: false }], there) !== of;
      /** @type {Move[]} */
      const moves = [];
      for (const [path, e] of replaced) {
        if (!plays(text, path) || plays(before, path)) continue;
        if (!beside.has(path)) {
          /* in a folder that is linked nothing is written: beside that folder */
          const link = e.place?.link.name, from = link && link !== path ? posix.join(posix.dirname(link), posix.basename(path)) : path;
          const to = freeName(from, (name) => names.has(lowered(name)) && !alike(joined.get(name), e)), [stem, now] = [path, to].map((name) => name.replace(/\.[^./]*$/, ''));
          for (const [near, its] of side) {
            if (near !== path && !(near.startsWith(`${stem}.`) && !near.slice(stem.length).includes('/') && !names.has(lowered(now + near.slice(stem.length))))) continue;
            const name = near === path ? to : now + near.slice(stem.length);
            joined.set(name, as(its, near, name));
            names.add(lowered(name));
          }
          beside.set(path, to);
          told.push({ from: posix.basename(path), to: posix.basename(to), replaced: true });
        }
        moves.push({ from: path, to: /** @type {string} */ (beside.get(path)), folder: false });
      }
      if (moves.length) joined.set(page, await written(repo, pointed(text, dir, moves, there), entry.mode));
    }
  }
  return told;
}

/**
 * Both sides' changes since `base`: the version made of them (`joined`), or the questions there are (`conflicts`), answered
 * by `choices` when they are of these very files. `renamed`, `moves`: see apart. `who`: what the person here is called.
 * `undone`: the syncs that were taken back here and that theirs, or what it was made from, has in it.
 * @param {Repo} repo @param {Sides & { choices: Choice[], who?: string, undone?: Undone[] }} o
 * @returns {Promise<{ joined: Version, conflicts: Omit<Conflict, 'by'>[], renamed: Renamed[], moves: Move[] }>}
 */
export async function joinVersions(repo, { choices, who = '', undone = [], ...sides }) {
  const hooks = await historyHooks();
  const { laid: [began, laid, theirs, ...earlier], at } = await aligned(repo, [sides.base, sides.ours, sides.theirs, ...undone.flatMap((u) => [u.base, u.ours, u.theirs])]);
  /** what was asked about then, and theirs is not as ours was @type {Set<string>} */
  const ask = new Set();
  /* a folder may be left that has only a compound clip another timeline plays */
  const timelines = (/** @type {Version[]} */ versions) => Promise.all(versions.map(async (of) => new Set((await usesOf(repo, of)).keys())));
  /* one of them deleted the timeline these markers are of: what the other put in them does not go, or stay, without a word */
  const deletedIn = (/** @type {string} */ path, /** @type {Set<string>} */ had, /** @type {Set<string>} */ side) => { const part = isState(hooks, path) ? within(hooks, path) : null; return part !== null && had.has(part) && !side.has(part); };
  let base = began, own = laid;
  for (const [i, { afresh, moves: then }] of undone.entries()) {
    const [b, o, t] = earlier.slice(i * 3);
    for (const [path, was] of b) {
      const [mine, other] = [o.get(path), t.get(path)];
      if (!alike(mine, was) && !alike(other, was) && !alike(mine, other) && !alike(theirs.get(path), mine)) ask.add(path);
    }
    const [had, , others] = await timelines([b, o, t]);
    for (const path of o.keys()) if (!b.has(path) && !theirs.has(path) && deletedIn(path, had, others)) ask.add(path);
    /* what got a name of its own then has that in theirs */
    if (!afresh) [base, own] = [await moved(repo, base, then), await moved(repo, own, then)];
  }
  const { ours, renamed, moves } = await apart(repo, { base, ours: own, theirs, who });
  const chosen = new Map(choices.map((c) => [`${c.path}\0${c.mine}\0${c.theirs}`, c.keep]));
  /** @type {Version} */
  let joined = new Map();
  /** @type {Clash[]} */
  const clashes = [];
  const differs = (/** @type {string} */ path) => ({ path, mine: ours.get(path)?.oid ?? null, theirs: theirs.get(path)?.oid ?? null });
  const paths = [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].sort();
  /** What both have of a plugin's own state, joined; null: it is none, or one of them has none of it. @param {string} path */
  const both = async (path) => {
    const [o, t] = [ours.get(path), theirs.get(path)];
    if (!o || !t || o.media || t.media) return null;
    const [was, a, z] = [await textOf(repo, path, base.get(path)), await textOf(repo, path, o), await textOf(repo, path, t)];
    return a === null || z === null ? null : hooks.map((h) => h.join?.(path, was, a, z)).find((x) => typeof x === 'string') ?? null;
  };
  const [had, mine, others] = await timelines([base, ours, theirs]), deleted = (/** @type {string} */ path, /** @type {Set<string>} */ side) => deletedIn(path, had, side);
  /** @type {Set<string>} */
  const picked = new Set();
  for (const path of paths) {
    const b = base.get(path), o = ours.get(path), t = theirs.get(path), clash = differs(path);
    const keep = chosen.get(`${path}\0${clash.mine}\0${clash.theirs}`);
    /** @type {Entry | undefined} */
    let is;
    if (alike(o, t)) is = o;
    else if (keep) { is = keep === 'mine' ? o : t; picked.add(path); }
    else if (alike(t, b) && !ask.has(path) && !(o && !b && deleted(path, others))) is = o;
    else if ((alike(o, b) && !ask.has(path) && !(t && !b && deleted(path, mine))) || (o?.place && o.place.to === t?.place?.to)) is = t;
    else {
      const text = await both(path);
      if (text !== null) is = await written(repo, text, o?.mode);
      /* markers taken away by one, changed by the other, of a timeline both have */
      else if (isState(hooks, path) && !(o && t) && !deleted(path, mine) && !deleted(path, others)) is = o ?? t;
      else { clashes.push(clash); continue; }
    }
    if (is) joined.set(path, is);
  }
  if (clashes.length) return { joined, renamed, moves, conflicts: await questions(repo, { ours, theirs, clashes, at, paths, differs, deleted: (path) => deleted(path, mine) || deleted(path, others) }) };
  renamed.push(...await besides(repo, { base, ours, theirs, joined, picked }));
  for (const h of hooks) { const texts = await h.mended?.(toRead(repo, joined), toRead(repo, base)); if (texts) joined = await withTexts(repo, joined, texts); }
  /** @type {Version} */
  const gone = new Map();
  for (const path of paths) { const had = base.get(path) ?? ours.get(path) ?? theirs.get(path); if (had && !joined.has(path)) gone.set(path, had); }
  if (gone.size) {
    const view = versionView(repo, joined, versionView(repo, gone)), films = [...joined.keys()];
    /** @type {Move[]} */
    const others = [];
    const names = new Set([...joined.keys()].map(lowered));
    for (const h of hooks) {
      const back = [...(await h.keptIn?.(view, films))?.keys() ?? []].filter((path) => gone.has(path) && !joined.has(path));
      /* a timeline's markers come back with it, not on their own */
      const parts = new Set(back.filter((path) => !isState(hooks, path)).map((path) => within(hooks, path)));
      for (const path of back) {
        if (joined.has(path) || others.some(({ from }) => from === path) || (isState(hooks, path) && !parts.has(within(hooks, path)))) continue;
        /* another file has its name but for a capital or an accent, which most disks take for the same */
        const to = names.has(lowered(path)) ? freeName(path, (name) => names.has(lowered(name))) : path;
        joined.set(to, as(/** @type {Entry} */ (gone.get(path)), path, to));
        names.add(lowered(to));
        if (to !== path) others.push({ from: path, to, folder: false });
      }
    }
    const there = allIn(joined);
    if (others.length) for (const [path, entry] of joined) {
      const text = READS.test(path) ? await textOf(repo, path, entry) : null, now = text === null ? null : pointed(text, posix.dirname(path), others, there);
      if (now !== null && now !== text) joined.set(path, await written(repo, now, entry.mode));
    }
    renamed.push(...others.map(({ from, to }) => ({ from: posix.basename(from), to: posix.basename(to) })));
  }
  return { joined, conflicts: [], renamed, moves };
}

/**
 * The clashes as a person is asked about them: a timeline once, with all that is its own; a file several timelines use, or
 * none, for itself.
 * @param {Repo} repo
 * @param {{ ours: Version, theirs: Version, clashes: Clash[], at: (side: number, folder: string) => string, paths: string[], differs: (path: string) => Clash, deleted: (path: string) => boolean }} o
 * @returns {Promise<Omit<Conflict, 'by'>[]>}
 */
async function questions(repo, { ours, theirs, clashes, at, paths, differs, deleted }) {
  const hooks = await historyHooks();
  const used = [await usesOf(repo, ours), await usesOf(repo, theirs)], names = [await namesIn(repo, ours), await namesIn(repo, theirs)];
  const usedBy = (/** @type {string} */ path) => {
    /* in a timeline's folder it is of that one, unless only others play it: those that changed folders since */
    const own = within(hooks, path), by = [...new Set(used.flatMap((of) => [...of].filter(([, files]) => files.has(path)).map(([folder]) => folder)))];
    return own === null || (by.length && !by.includes(own)) ? by : [own];
  };
  const shown = (/** @type {string} */ folder) => ({ folder: at(2, folder), mineFolder: at(1, folder) });
  /** @type {Map<string, Omit<Conflict, 'by'> & { of: Clash[] }>} */
  const out = new Map();
  for (const clash of clashes) {
    const { path } = clash, users = usedBy(path), key = users.length === 1 ? users[0] : path;
    const known = out.get(key);
    if (known) { known.of.push(clash); continue; }
    if (users.length === 1) {
      const name = names.map((of) => of(key)?.name).find((x) => x && x !== posix.basename(key)) ?? posix.basename(key);
      const files = paths.filter((p) => { const { mine, theirs: other } = differs(p), by = mine === other ? [] : usedBy(p); return by.length === 1 && by[0] === key && (!isState(hooks, p) || deleted(p)); });
      out.set(key, { key, name, files: files.map(differs), of: [clash], ...shown(key) });
    } else {
      const page = posix.basename(path) === 'index.html' ? posix.basename(posix.dirname(path)) : posix.basename(path).replace(/\.html?$/, '');
      out.set(key, { key, name: page, files: [clash], of: [clash], ...(users.length ? shown(users[0]) : {}) });
    }
  }
  return [...out.values()].map(({ of, ...conflict }) => ({
    ...conflict, ...(of.every((c) => c.mine === null) ? { gone: /** @type {const} */ ('mine') } : of.every((c) => c.theirs === null) ? { gone: /** @type {const} */ ('theirs') } : {}),
  }));
}
