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
 *   no main timeline left      each deleted the one the other kept as theirs: another is made it (the plugin's `mended`)
 *   both changed it            a clash. One of a timeline, or of what only that timeline uses, is a question about all of
 *                              it: what is kept is then the timeline as that person has it, never half of each
 */
import { posix } from 'node:path';
import { lowered } from './history-restore.mjs';
import { textOf, versionView } from './history-store.mjs';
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
 * @typedef {{ from: string, to: string }} Renamed   what we added under a name they gave to another thing, and what it is called now
 */

export const alike = (/** @type {{ oid: string } | undefined} */ a, /** @type {{ oid: string } | undefined} */ b) => a?.oid === b?.oid;
const READS = /\.(html?|css|[cm]?js|json|svg)$/i;
const STUDIO = '.openfilm/';

/** The folders on the way to a file, the outermost first. @param {string} path */
const above = (path) => { const parts = path.split('/'); return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/')); };
const foldersOf = (/** @type {Version} */ version) => new Set([...version.keys()].flatMap(above));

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
 * `text`, of a file in `dir`, with what moved named where it is now: by its path from there, or from the project. The rest
 * stays byte for byte. ponytail: a name put together while a page runs (`'photo' + n`) is not seen, as when a file is renamed.
 * @param {string} text @param {string} dir @param {{ from: string, to: string, folder: boolean }[]} moves
 */
function pointed(text, dir, moves) {
  /** @type {Map<string, { now: string, folder: boolean }>} */
  const forms = new Map();
  for (const { from, to, folder } of moves) {
    const pairs = [[from, to]];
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
 * @param {Repo} repo @param {Sides & { who: string }} o @returns {Promise<{ ours: Version, renamed: Renamed[] }>}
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
  if (!moves.size) return { ours, renamed: [] };

  const all = [...moves.values()];
  /** @type {Version} */
  const out = new Map();
  for (const [path, entry] of ours) {
    const to = movedTo(path), changed = to !== path || !alike(entry, base.get(path));
    out.set(to, entry.place ? { ...entry, place: { ...entry.place, link: { ...entry.place.link, name: movedTo(entry.place.link.name) } } } : entry);
    const text = changed && READS.test(path) ? await textOf(repo, path, entry) : null;
    let now = text === null ? null : pointed(text, posix.dirname(path), all);
    if (now !== null && path.startsWith(STUDIO)) {
      for (const { folder, to: at, n } of all) if (folder) for (const h of hooks) now = h.renamed?.(path, now, at, `(${[who.slice(0, 24).trim(), n > 1 || !mark ? n + (mark ? 0 : 1) : ''].filter(Boolean).join(' ')})`) ?? now;
    }
    if (now !== null && now !== text) out.set(to, await written(repo, now, entry.mode));
  }
  const [was, is] = [await namesIn(repo, ours), await namesIn(repo, out)];
  return { ours: out, renamed: all.filter((m) => m.told).map(({ from, to }) => ({ from: was(from)?.name ?? posix.basename(from), to: is(to)?.name ?? posix.basename(to) })) };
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
/** A version with other texts in it (null: none there). @param {Repo} repo @param {Version} version @param {Map<string, string | null>} texts */
async function withTexts(repo, version, texts) {
  const out = new Map(version);
  for (const [path, text] of texts) if (text === null) out.delete(path); else out.set(path, await written(repo, text, version.get(path)?.mode));
  return out;
}

/** The three laid out alike, for a timeline made the main one by one of them; `at`: where a timeline is in a side as it was. @param {Repo} repo @param {Sides} sides @returns {Promise<Sides & { at: (side: 'ours' | 'theirs', folder: string) => string }>} */
async function aligned(repo, sides) {
  for (const h of await historyHooks()) {
    const moved = await h.aligned?.({ base: toRead(repo, sides.base), ours: toRead(repo, sides.ours), theirs: toRead(repo, sides.theirs) });
    if (!moved) continue;
    return { base: await withTexts(repo, sides.base, moved.base), ours: await withTexts(repo, sides.ours, moved.ours), theirs: await withTexts(repo, sides.theirs, moved.theirs), at: moved.at };
  }
  return { ...sides, at: (_side, folder) => folder };
}

/**
 * Both sides' changes since `base`: the version made of them (`joined`), or the questions there are (`conflicts`), answered
 * by `choices` when they are of these very files. `renamed`: see apart. `who`: what the person here is called.
 * @param {Repo} repo @param {Sides & { choices: Choice[], who?: string }} o
 * @returns {Promise<{ joined: Version, conflicts: Omit<Conflict, 'by'>[], renamed: Renamed[] }>}
 */
export async function joinVersions(repo, { choices, who = '', ...sides }) {
  const hooks = await historyHooks();
  const { base, ours: laid, theirs, at } = await aligned(repo, sides);
  const { ours, renamed } = await apart(repo, { base, ours: laid, theirs, who });
  const chosen = new Map(choices.map((c) => [`${c.path}\0${c.mine}\0${c.theirs}`, c.keep]));
  /** @type {Version} */
  let joined = new Map();
  /** @type {Clash[]} */
  const clashes = [];
  const differs = (/** @type {string} */ path) => ({ path, mine: ours.get(path)?.oid ?? null, theirs: theirs.get(path)?.oid ?? null });
  const paths = [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].sort();
  for (const path of paths) {
    const b = base.get(path), o = ours.get(path), t = theirs.get(path), { mine, theirs: other } = differs(path);
    const keep = chosen.get(`${path}\0${mine}\0${other}`);
    /** @type {Entry | undefined} */
    let is;
    if (alike(o, t)) is = o;
    else if (keep) is = keep === 'mine' ? o : t;
    else if (alike(t, b)) is = o;
    else if (alike(o, b) || (o?.place && o.place.to === t?.place?.to)) is = t;
    else {
      const [was, a, z] = o && t && !o.media && !t.media ? [b ? await textOf(repo, path, b) : null, await textOf(repo, path, o), await textOf(repo, path, t)] : [null, null, null];
      const text = o && a !== null && z !== null ? hooks.map((h) => h.join?.(path, was, a, z)).find((x) => typeof x === 'string') : null;
      if (typeof text !== 'string') { clashes.push({ path, mine, theirs: other }); continue; }
      is = await written(repo, text, o?.mode);
    }
    if (is) joined.set(path, is);
  }
  if (clashes.length) return { joined, renamed, conflicts: await questions(repo, { ours, theirs, clashes, at, paths, differs }) };
  for (const h of hooks) { const texts = await h.mended?.(toRead(repo, joined), toRead(repo, base)); if (texts) joined = await withTexts(repo, joined, texts); }
  /** @type {Version} */
  const gone = new Map();
  for (const path of paths) { const had = base.get(path) ?? ours.get(path) ?? theirs.get(path); if (had && !joined.has(path)) gone.set(path, had); }
  if (gone.size) {
    const view = versionView(repo, joined, versionView(repo, gone)), films = [...joined.keys()];
    /** @type {Parameters<typeof pointed>[2]} */
    const moves = [];
    const names = new Set([...joined.keys()].map(lowered));
    for (const h of hooks) for (const path of (await h.keptIn?.(view, films))?.keys() ?? []) {
      const had = gone.get(path);
      if (!had || joined.has(path) || moves.some(({ from }) => from === path)) continue;
      /* another file has its name but for a capital or an accent, which most disks take for the same */
      let to = path;
      for (let n = 2; names.has(lowered(to)); n += 1) to = path.replace(/(\.[^./]*)?$/, (ext) => `-${n}${ext}`);
      joined.set(to, had);
      names.add(lowered(to));
      if (to !== path) moves.push({ from: path, to, folder: false });
    }
    if (moves.length) for (const [path, entry] of joined) {
      const text = READS.test(path) ? await textOf(repo, path, entry) : null, now = text === null ? null : pointed(text, posix.dirname(path), moves);
      if (now !== null && now !== text) joined.set(path, await written(repo, now, entry.mode));
    }
    renamed.push(...moves.map(({ from, to }) => ({ from: posix.basename(from), to: posix.basename(to) })));
  }
  return { joined, conflicts: [], renamed };
}

/**
 * The clashes as a person is asked about them: a timeline once, with all that is its own; a file several timelines use, or
 * none, for itself.
 * @param {Repo} repo
 * @param {{ ours: Version, theirs: Version, clashes: Clash[], at: (side: 'ours' | 'theirs', folder: string) => string, paths: string[], differs: (path: string) => Clash }} o
 * @returns {Promise<Omit<Conflict, 'by'>[]>}
 */
async function questions(repo, { ours, theirs, clashes, at, paths, differs }) {
  const hooks = await historyHooks();
  const used = [await usesOf(repo, ours), await usesOf(repo, theirs)], names = [await namesIn(repo, ours), await namesIn(repo, theirs)];
  const usedBy = (/** @type {string} */ path) => {
    const own = within(hooks, path);
    return own === null ? [...new Set(used.flatMap((of) => [...of].filter(([, files]) => files.has(path)).map(([folder]) => folder)))] : [own];
  };
  const shown = (/** @type {string} */ folder) => ({ folder: at('theirs', folder), mineFolder: at('ours', folder) });
  /** @type {Map<string, Omit<Conflict, 'by'> & { of: Clash[] }>} */
  const out = new Map();
  for (const clash of clashes) {
    const { path } = clash, users = usedBy(path), key = users.length === 1 ? users[0] : path;
    const known = out.get(key);
    if (known) { known.of.push(clash); continue; }
    if (users.length === 1) {
      const name = names.map((of) => of(key)?.name).find((x) => x && x !== posix.basename(key)) ?? posix.basename(key);
      const files = paths.filter((p) => { const { mine, theirs: other } = differs(p), by = mine === other ? [] : usedBy(p); return by.length === 1 && by[0] === key && !hooks.some((h) => h.join && h.unsaid?.(p)); });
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
