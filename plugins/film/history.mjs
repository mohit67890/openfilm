// @ts-check
/**
 * What the film library tells the kernel's version history (studio/server/plugin-hooks.mjs): which files a version
 * keeps for the film (film.html and every file it uses, media too), its own state in Studio's folder, what changed told
 * as the film (scenes and sounds added, removed, edited), when the film is lost, and how film.html merges three ways, by
 * its clips. Its reading is still Studio's own modules (plugins/film/lib/film-doc.mjs, plugins/film/server/closure.mjs, person-merge.mjs),
 * which move into this folder with the rest of the film (internal/plugin-system.md §12).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  alike, clipFile, FILM_FILE, filmClosure, filmDiff, filmHtml, filmReplaced, folderView, kindOf, merge3, readFilmFile, readProjectFilm, settleFiles, settleProjectFilm,
  STUDIO_STATE, unitsOf,
} from './lib/film-core.mjs';
import { TOOL_DIR } from 'openfilm/plugin-server';
import { mergeMarkers, parseMarkers } from './markers.mjs';
import { COVERS, PARTS, TIMELINES } from './server/compound.mjs';
import { compoundOuter } from './server/parts.mjs';
import { alignedTimelines, timelineName, mendedTimelines } from './server/timelines.mjs';
import { SOCIAL_FILE, TITLES, socialIn } from './server/social.mjs';
/** @typedef {import('./server/social.mjs').Social} Social */

/* what a page may draw with */
const PICTURE = /\.(html?|css|[cm]?js|json|svg|woff2?|ttf|otf|png|jpe?g|gif|webp|avif|mp4|mov|m4v|webm|mp3|m4a|wav|aac|ogg|opus|flac)$/i;

/** A film.html text read (null: none, or one that does not read), and its clips by id: a picture or a sound, its file. */
function clipsOf(/** @type {string} */ text) {
  /** @type {Map<string, { sound: boolean, file: string }>} */
  const clips = new Map();
  const doc = text.trim() ? readFilmFile(text).doc : null;
  for (const track of doc?.tracks ?? []) {
    for (const clip of track.clips) {
      const src = String(clip.src);
      clips.set(clip.id, { sound: kindOf(clip) === 'sound', file: clipFile(src) ?? src });
    }
  }
  return { film: /** @type {import('./lib/film-core.mjs').FilmValue | null} */ (doc), clips };
}

/**
 * @typedef {{ added: number, removed: number, edited: number }} Counts
 * @typedef {{ scenes: Counts, sounds: Counts, stage: boolean, other: boolean, changed: boolean }} FilmSummary
 *   what changed, as the film tells it: its scenes (the clips with a picture) and its sounds, each added, removed or
 *   edited (moved, trimmed, restyled, or its file changed); `stage`: the picture's size; `other`: files no clip names
 *   changed that a page may draw with (its shared code, a font, a picture): the picture may look different though no
 *   clip did. Notes, scripts and Studio's markers change nothing of the picture: `changed` is false for them alone.
 */

/**
 * film.html merged three ways by its clips, as Studio merges an agent's write over the person's edits (merge3): what
 * only `theirs` changed from `base` is theirs, what only `ours` changed is ours, and where both changed one thing ours
 * stands (`clash`, when that thing is one `theirs` changed). Null when one of them does not read as a film.
 * @param {string} base @param {string} ours @param {string} theirs @returns {{ text: string, clash: boolean } | null}
 */
export function mergeFilm(base, ours, theirs) {
  const [b, o, t] = [base, ours, theirs].map((text) => readFilmFile(text).value);
  if (!b || !o || !t) return null;
  try {
    const { value, kept } = merge3(b, o, t);
    /* merge3 names every unit where ours stands over theirs; a clash is one theirs changed too */
    const [left, other] = [unitsOf(b), unitsOf(t)];
    return { text: filmHtml(value, ours), clash: kept.some((k) => !alike(left.get(k), other.get(k))) };
  } catch {
    return null;
  }
}

/** What the timelines are called and their order (server/timelines.mjs), and Studio's own state of one of them. */
const INDEX = `${TOOL_DIR}/timelines.json`;
const TAB = /^(?:timelines|covers|parts)\/[^/]+/;
/** The folder of a film inside the film, at any depth: another timeline, a cover, a compound clip. Each is edited, and remembered, as a film of its own. */
const INNER = /^(?:(?:timelines|covers|parts)\/[^/]+\/)+/;
const isInnerState = (/** @type {string} */ path) => INNER.test(path) && STUDIO_STATE.includes(path.replace(INNER, ''));

/** The films inside the project's own among `paths`. @param {Iterable<string>} paths */
const innerFilms = (paths) => [...paths].filter((path) => path !== FILM_FILE && path.replace(INNER, '') === FILM_FILE);

/** The films inside the one at `root`, by their folders. @param {string} root @param {string} [under] @returns {string[]} */
function filmsIn(root, under = '') {
  return [TIMELINES, COVERS, PARTS].flatMap((kind) => {
    let names = /** @type {string[]} */ ([]);
    try { names = readdirSync(join(root, under, kind)); } catch { /* it has none */ }
    return names.map((name) => `${under}${kind}/${name}`)
      .filter((folder) => statSync(join(root, folder, FILM_FILE), { throwIfNoEntry: false })?.isFile())
      .flatMap((folder) => [folder, ...filmsIn(root, `${folder}/`)]);
  });
}

/** The film and every one inside it, with what each uses; what they are called, what it is posted with, and each one's own state. @param {string} root */
async function keptOf(root) {
  const inner = filmsIn(root);
  const held = await filmClosure(folderView(root), inner.map((folder) => `${folder}/${FILM_FILE}`));
  for (const path of [INDEX, SOCIAL_FILE, ...inner.flatMap((folder) => STUDIO_STATE.map((state) => `${folder}/${state}`))]) {
    const size = statSync(join(root, path), { throwIfNoEntry: false });
    if (size?.isFile()) held.set(path, size.size);
  }
  return held;
}

/** An object's fields changed on two sides, both kept; where both changed one, ours stands. @param {any} base @param {any} ours @param {any} theirs */
function joinFields(base, ours, theirs) {
  const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const value = same(ours[key], base[key]) ? theirs[key] : ours[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Two orders of the timelines made from one: theirs when only they moved any, else ours, with what they added after. @param {string[]} base @param {string[]} ours @param {string[]} theirs */
function joinOrder(base, ours, theirs) {
  if (String(ours) === String(base)) return theirs;
  const gone = base.filter((tab) => !theirs.includes(tab));
  return [...ours.filter((tab) => !gone.includes(tab)), ...theirs.filter((tab) => !base.includes(tab) && !ours.includes(tab))];
}

const record = (/** @type {unknown} */ v) => (v && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, any>} */ (v) : {});
const list = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/**
 * Studio's own state of the film that two people changed at once (history-sync.mjs): both people's changes. Null: not one
 * of those, or it does not read. @param {string} path @param {string | null} base @param {string} ours @param {string} theirs
 */
function joinState(path, base, ours, theirs) {
  if (path !== INDEX && path !== SOCIAL_FILE && !STUDIO_STATE.includes(path) && !isInnerState(path)) return null;
  try {
    const [b, o, t] = [base ?? 'null', ours, theirs].map((text) => JSON.parse(text));
    if (path.endsWith('/markers.json')) return `${JSON.stringify(mergeMarkers(parseMarkers(b), parseMarkers(o), parseMarkers(t)), null, 2)}\n`;
    const out = joinFields(record(b), record(o), record(t));
    if (path === SOCIAL_FILE) return `${JSON.stringify(joinSocial(socialIn(b), socialIn(o), socialIn(t)), null, 2)}\n`;
    if (path === INDEX) {
      /* an OpenFilm that does not know which timeline is where leaves that out: it changed nothing of it */
      for (const by of ['names', 'came']) if ([o, t].some((side) => record(side)[by])) out[by] = joinFields(record(record(b)[by]), record(record(o)[by] ?? record(b)[by]), record(record(t)[by] ?? record(b)[by]));
      out.order = joinOrder(list(record(b).order), list(record(o).order), list(record(t).order));
    }
    return `${JSON.stringify(out, null, 2)}\n`;
  } catch { return null; }
}

/** What a film is posted with, written by two: every title, and both descriptions, one after the other, so that nothing anyone wrote is lost. @param {Social} base @param {Social} ours @param {Social} theirs */
function joinSocial(base, ours, theirs) {
  const [mine, other] = [ours.description, theirs.description];
  const texts = mine === base.description || other.includes(mine) ? [other] : other === base.description || mine.includes(other) ? [mine] : [mine, other];
  const titles = joinOrder(base.titles, ours.titles, theirs.titles);
  /* more titles than there is room for */
  const description = [...texts, titles.slice(TITLES).join('\n')].filter(Boolean).join('\n\n');
  return { ...(titles.length ? { titles: titles.slice(0, TITLES) } : {}), ...(description ? { description } : {}) };
}

/** What a timeline is called by the index's text, by its folder ('': the film's own, '' too when it has no name). @param {string | null} text @param {string} folder */
function calledIn(text, folder) {
  const index = (() => { try { return record(JSON.parse(text ?? 'null')); } catch { return {}; } })();
  const name = folder ? record(index.names)[folder] : index.main;
  return typeof name === 'string' && name.trim() ? timelineName(name) : folder.replace(/^.*\//, '');
}

/** @type {import('openfilm/plugin-server').HistoryHooks} */
export const history = {
  whole: compoundOuter,
  /* a timeline's own folder has a history of that timeline alone; the film's has all of them */
  scope(root) {
    const whole = compoundOuter(root), here = relative(whole, root).split(sep).join('/');
    const text = (() => { try { return readFileSync(join(whole, INDEX), 'utf8'); } catch { return null; } })();
    return { part: here ? calledIn(text, here) : null, main: calledIn(text, ''), parts: 1 + filmsIn(whole).filter((folder) => /^timelines\/[^/]+$/.test(folder)).length };
  },
  kept: keptOf,
  /* the same, read from a version's files (an earlier Studio's history brought up to date, history-migrate.mjs) */
  async keptIn(view, paths = []) {
    const held = await filmClosure(view, innerFilms(paths));
    /* and the state of those that are there only because another plays them */
    for (const film of innerFilms(held.keys())) for (const state of STUDIO_STATE) {
      const path = film.slice(0, -FILM_FILE.length) + state, size = held.has(path) ? null : await view.size(path);
      if (size !== null) held.set(path, size);
    }
    return held;
  },
  /* each timeline, cover and compound clip, by its folder, and what it is made of itself */
  async uses(view, paths) {
    /** @type {Map<string, Set<string>>} */
    const own = new Map(), out = new Map();
    for (const film of [FILM_FILE, ...innerFilms(paths)]) own.set(film, new Set((await filmClosure(view, film === FILM_FILE ? [] : [film], { own: film, includeSiblings: false })).keys()));
    /* a compound clip in a timeline's folder is of the one that plays it, when that is in another folder now */
    /** @type {(film: string, seen?: Set<string>) => string} */
    const tabOf = (film, seen = new Set()) => {
      const tab = TAB.exec(film)?.[0] ?? '', by = seen.has(film) || !tab || film === `${tab}/${FILM_FILE}` ? [] : [...own.keys()].filter((other) => other !== film && own.get(other)?.has(film));
      return !by.length || by.some((other) => other.startsWith(`${tab}/`)) ? tab : tabOf(by[0], seen.add(film));
    };
    for (const [film, files] of own) {
      const tab = tabOf(film);
      /* one left in the folder of a timeline that is gone, which nothing plays, is of none */
      if (files.size && (!tab || own.has(`${tab}/${FILM_FILE}`))) out.set(tab, new Set([...out.get(tab) ?? [], ...files]));
    }
    return out;
  },
  state: STUDIO_STATE,
  /* before a version is saved: a write of an agent's not merged yet is merged first, so the version has the person's
     edits (person-edits.mjs) */
  async settle(root) {
    for (const film of [root, ...filmsIn(root).map((folder) => join(root, folder))]) {
      await settleProjectFilm(film);
      await settleFiles(film);
    }
  },
  /* what a version's folder shows of the film: its doc (the version's film read as the edit reads one) */
  async preview(root) {
    return { doc: (await readProjectFilm(root)).doc };
  },
  /* film.html put back as a version had it: the person's edits kept over agents' writes are let go */
  replaced(root, paths) {
    if (!paths || paths.includes(FILM_FILE)) filmReplaced(root);
    for (const folder of filmsIn(root)) if (!paths || paths.includes(`${folder}/${FILM_FILE}`)) filmReplaced(join(root, folder));
  },
  async summary({ before, after, paths }) {
    const was = clipsOf((await before(FILM_FILE)) ?? '');
    const now = clipsOf((await after(FILM_FILE)) ?? '');
    const changed = new Set(paths);
    const counts = () => ({ added: 0, removed: 0, edited: 0 });
    /* by clip, as a merge and an undo tell it (plugins/film/lib/film-diff.mjs); a clip whose file changed is edited too */
    const diff = filmDiff(was.film, now.film);
    const summary = { scenes: counts(), sounds: counts(), stage: diff.stage, other: false };
    const tally = (/** @type {{ sound: boolean } | undefined} */ clip) => (clip?.sound ? summary.sounds : summary.scenes);
    for (const id of diff.added) tally(now.clips.get(id)).added += 1;
    for (const id of diff.removed) tally(was.clips.get(id)).removed += 1;
    const edited = new Set(diff.edited);
    for (const [id, clip] of now.clips) if (was.clips.has(id) && changed.has(clip.file)) edited.add(id);
    for (const id of edited) tally(now.clips.get(id)).edited += 1;
    const files = new Set([...now.clips.values()].map((clip) => clip.file));
    summary.other = paths.some((path) => path !== FILM_FILE && !files.has(path) && PICTURE.test(path) && !path.startsWith(`${TOOL_DIR}/`));
    return { ...summary, changed: summary.stage || summary.other || [summary.scenes, summary.sounds].some((c) => c.added || c.removed || c.edited) };
  },
  /* the film is lost: film.html is not there, and the version checked out holds one (a project with no film yet has
     none to lose: its versions hold what it has, its boards, its notes) */
  async lost(root, { held }) {
    if (statSync(join(root, FILM_FILE), { throwIfNoEntry: false })?.isFile()) return false;
    return held(FILM_FILE);
  },
  restorable: [FILM_FILE],
  /* kept with versions only since films are shared, or since there are any (what it is posted with): a version from before says nothing of them */
  unsaid: (path) => path === INDEX || path === SOCIAL_FILE || isInnerState(path),
  join: joinState,
  aligned: alignedTimelines,
  mended: mendedTimelines,
  /* the timeline that is in `to` now was called as one of the other person's is */
  renamed(path, text, to, by) {
    if (path !== INDEX || !TAB.test(to)) return null;
    try {
      const index = record(JSON.parse(text)), name = record(index.names)[to];
      if (typeof name !== 'string') return null;
      return `${JSON.stringify({ ...index, names: { ...index.names, [to]: timelineName(`${name.slice(0, 39 - by.length)} ${by}`) } }, null, 2)}\n`;
    } catch { return null; }
  },
  /* the folders on the way to a file that are a film's: `timelines/A`, `timelines/A/parts/B` */
  folders(path) {
    const parts = (INNER.exec(path)?.[0] ?? '').split('/');
    return parts.flatMap((_, i) => (i % 2 ? [parts.slice(0, i + 1).join('/')] : []));
  },
  /* a file, or a folder of a film's, as a person knows it: the timeline it is of */
  part(path, read) {
    const tab = !path || path === FILM_FILE || STUDIO_STATE.includes(path) ? '' : TAB.exec(path)?.[0];
    if (tab === undefined) return null;
    return { key: tab, name: calledIn(read(INDEX), tab) };
  },
  merge: { [FILM_FILE]: mergeFilm },
};
