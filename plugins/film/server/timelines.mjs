// @ts-check
/**
 * A project's timelines: cuts of its film side by side, as video editors keep them (a 16:9 one and a 9:16 one, a
 * 15-second teaser, a rough cut kept beside the fine one), all from the project's one library of media.
 *
 *   film.html                     the project's own timeline and its cover, wherever its tab is (River, 2026-12-04: no
 *                                 "main" one to the person; what is exported is the one shown unless another is
 *                                 picked), and what every tool outside the editor reads, as before
 *   timelines/<folder>/film.html  each other one, a film of its own named from there (`../../assets/a.mp4`), as a
 *                                 compound clip's film is under parts/ (plugin.json `parts`: the project they are part
 *                                 of is the one listed, its media theirs); its own .openfilm/ keeps its settings
 *   .openfilm/timelines.json      { main?: name, names: { <folder>: name }, order: [<folder>…] }: what each is called
 *                                 and in what order its tabs come ('' the main one: first when not in it); a folder not
 *                                 in it is shown after, by its name. `came`: { <folder>: <which> }: which timeline is in a
 *                                 folder, by where it was at first (a new one: that and a number of its own; not said: the
 *                                 folder itself), so two people's work on one timeline meets wherever it is now
 *                                 (alignedTimelines)
 *
 * A timeline is made blank (the main one's stage and head, no clips) or as a copy of one; renamed (its name only: its
 * folder, and so the project it is opened as, stays); deleted, with what is in it (not into
 * the recycle bin, where it would be one of the person's projects; the media stays in the project's); or made the main one, which
 * swaps the two films (and their settings, markers and names), each's files named again from where it is now.
 *
 * A timeline can be a clip of another, as a compound clip is (`<iframe src="timelines/Intro/film.html#t=0,8">`; from a
 * timeline `../Intro/film.html`, the main one `../../film.html`): played as a film in the film, what changes in it
 * changes there. Each timeline says which it holds (`nests`), so none is put in one it holds, at any depth.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, constants, copyFile, mkdir, open, readFile, readdir, rename as move, rmdir, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { isProjectFolder } from 'openfilm/kernel/project-folder';
import { isGraphic } from 'openfilm/kernel/server/saved';
import { readStore, removeFile, replaceFile, tempPath, whenFree, writeAtomic } from 'openfilm/kernel/server/atomic';
import { FILM_FILE, readFilmFile, readFilmUtf8, rewriteFilmResources } from '../lib/film-doc.mjs';
import { TIMELINES, srcInto, srcOutOf } from './compound.mjs';
import { forgetFilm, forgetWithin as forgetPersonEdits } from './person-edits.mjs';

export { TIMELINES };
/** What each is called and their order, in the main project's own folder. */
const INDEX = '.openfilm/timelines.json';
/** Studio's own state of a film that goes with it: its editor's settings, its markers, its subtitles' look. */
const OWN_STATE = ['.openfilm/settings.json', '.openfilm/markers.json', '.openfilm/subtitles.json'];
/** How many a project may have, the main one too. */
export const TIMELINES_MAX = 20;

export class TimelineError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** @typedef {{ main?: string, names: Record<string, string>, order: string[], came?: Record<string, string> }} TimelineIndex */
/** @typedef {{ folder: string, name: string, main: boolean, nests: string[] }} Timeline `folder` '' for the main one; `nests`: the timelines it holds as clips (their folders) */

/** The main project of `root` when it is one of its timelines (`<project>/timelines/<folder>`), else `root`. @param {string} root */
export function timelineOuter(root) {
  const at = resolve(root);
  const up = resolve(at, '..', '..');
  return resolve(at, '..') === resolve(up, TIMELINES) && isProjectFolder(up) ? up : at;
}

/** A name as a person gave it: one line, not empty, 40 characters at most. @param {unknown} name */
export function timelineName(name) {
  const clean = String(name ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!clean) throw new TimelineError('a timeline needs a name');
  return clean;
}

/** A folder name for `name` that every disk takes (not `/ \ : * ? " < > |`, not ending in a dot or space). @param {string} name */
const folderStem = (name) => name.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s-]+|[.\s]+$/g, '') || 'timeline';

/**
 * CSS with each file it names (`url()`, `@import`) named by `move`; comments and other strings stay as they are. A color
 * file (`--of-lut`, `literal`) is read by its file's own name, so it is quoted (`quote`: the one that fits there) once
 * that has a space, a bracket or an apostrophe; any other is an address, in which a folder is escaped (`addressOf`).
 * @param {string} css @param {string} quote @param {(src: string, literal: boolean) => string} move
 */
export function movedCss(css, quote, move) {
  return css.replace(
    /\/\*.*?\*\/|(@import\s+)(&quot;|&#34;|&apos;|&#39;|["'])(.*?)\2|(\burl\(\s*)(&quot;|&#34;|&apos;|&#39;|["']?)(.*?)\5(\s*(?<!\\)\))|(&quot;|&#34;|&apos;|&#39;).*?\8|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'/gis,
    (all, rule, ruleQuote, path, open, own, src, close, _string, offset) => {
      if (rule) return rule + ruleQuote + move(path, false) + ruleQuote;
      if (!open) return all;
      const before = css.slice(Math.max(0, offset - 4000), offset).replace(/&#?\w+;/g, '');
      const now = move(src, /--of-lut\s*:[^;{}]*$/i.test(before));
      if (now === src) return all;
      const plain = now.replace(/\\./g, '');
      const q = !own ? (/[\s()']/.test(plain) ? quote : '') : /^(?:'|&apos;|&#39;)$/.test(own) && plain.includes("'") ? quote : own;
      return open + q + now + q + close;
    });
}
/** A folder in an address of CSS: escaped, with nothing left in it that a quote or a bracket there would end. @param {string} folder */
export const addressOf = (folder) => folder.split('/').map((part) => encodeURIComponent(part).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)).join('/');

/**
 * A film's text as it reads from another folder of the project: each file it names (src, href, url()) named again from
 * `to` ('' the project's own folder), as it was from `from`. Addresses with a scheme, from the root (`/`) or within the
 * page (`#`) stay as they are.
 * @param {string} text @param {string} from @param {string} to
 */
export function movedFilmText(text, from, to) {
  if (from === to) return text;
  const elsewhere = (/** @type {string} */ src) => /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('/') || src.startsWith('#') || !src.trim();
  const moved = (/** @type {string} */ src, /** @type {(folder: string) => string} */ as) => {
    if (elsewhere(src)) return src;
    const inProject = srcOutOf(src, as(from)), now = as(to);
    /* its own file, by its own name again (here, not in srcInto: a compound clip is drafted before its folder is known) */
    if (now && inProject.startsWith(`${now}/`)) return inProject.slice(now.length + 1);
    return now ? srcInto(inProject, now) : inProject;
  };
  return rewriteFilmResources(text, (src) => moved(src, escaped),
    (css, quote) => movedCss(css, quote, (src, literal) => moved(src, literal ? (folder) => folder : addressOf)));
}

/**
 * A film's text (in `folder`, '' the project's own) with its clips of other films, as the project names them, playing
 * those `to` says in their place, each named from the film's folder; what is after `#` kept.
 * @param {string} text @param {string} folder @param {Map<string, string>} to
 */
function repointedFilms(text, folder, to) {
  return text.replace(/(\s)src=(["'])([^"']+)\2/g, (whole, space, q, src) => {
    const cut = src.search(/[#?]/);
    const [path, rest] = cut < 0 ? [src, ''] : [src.slice(0, cut), src.slice(cut)];
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/') || !path) return whole;
    const now = to.get(srcOutOf(decoded(path), folder));
    return now === undefined ? whole : `${space}src=${q}${escaped(folder ? srcInto(now, folder) : now)}${rest}${q}`;
  });
}

/** The same, its clips of the film `a` playing `b` and those of `b` playing `a`. @param {string} text @param {string} folder @param {string} a @param {string} b */
export const swappedFilms = (text, folder, a, b) => repointedFilms(text, folder, new Map([[a, b], [b, a]]));

/** None when there is no file, or a damaged one; throws while it cannot be read. @param {string} root @returns {Promise<TimelineIndex>} */
const readIndex = async (root) => indexIn(await readStore(join(root, INDEX)));

/** @param {string | null} text @returns {TimelineIndex} */
function indexIn(text) {
  try {
    const raw = JSON.parse(text ?? 'null');
    const said = (/** @type {unknown} */ of) => (of && typeof of === 'object' ? Object.fromEntries(Object.entries(of).filter(([, v]) => typeof v === 'string')) : {});
    return { ...(typeof raw?.main === 'string' ? { main: raw.main } : {}), names: said(raw?.names), order: Array.isArray(raw?.order) ? raw.order.filter((/** @type {unknown} */ f) => typeof f === 'string') : [], ...(raw?.came ? { came: said(raw.came) } : {}) };
  } catch { return { names: {}, order: [] }; }
}
const indexText = (/** @type {TimelineIndex} */ index) => `${JSON.stringify(index, null, 2)}\n`;

/** @param {string} root @param {TimelineIndex} index */
async function writeIndex(root, index) {
  await mkdir(join(root, '.openfilm'), { recursive: true });
  await writeAtomic(join(root, INDEX), indexText(index));
}

/** The film of the timeline in `folder` ('' the main one), as the project names it. @param {string} folder */
const filmOf = (folder) => (folder ? `${folder}/${FILM_FILE}` : FILM_FILE);
/** A timeline's folder has the characters of its name: in an attribute, those an address reads otherwise are escaped. */
const escaped = (/** @type {string} */ path) => path.replace(/[%#?]/g, encodeURIComponent);
const decoded = (/** @type {string} */ text) => { try { return decodeURIComponent(text); } catch { return text; } };

/**
 * The timelines a film holds as clips (their folders, '' the main one), from its text; `folder`: where the film is
 * ('' the project's own folder). A src with a scheme or from the root is none.
 * @param {string} text @param {string} folder
 */
export function nestedTimelines(text, folder) {
  const out = new Set();
  for (const track of readFilmFile(text).value?.tracks ?? []) {
    for (const clip of track.clips ?? []) {
      const nested = timelineOfSrc(clip.src, folder);
      if (nested !== null) out.add(nested);
    }
  }
  return [...out];
}

/**
 * The timeline (its folder, '' the main one) a clip's `src` plays, in a film in `folder`; null for anything else.
 * @param {unknown} src @param {string} folder
 */
export function timelineOfSrc(src, folder) {
  /* as the film's reader gives it: the file's own name, a # or % in it that name's */
  const path = typeof src === 'string' ? src : '';
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/')) return null;
  const at = srcOutOf(path, folder);
  if (at === FILM_FILE) return '';
  return new RegExp(`^${TIMELINES}/[^/]+/${FILM_FILE.replace('.', '\\.')}$`).test(at) ? at.slice(0, -FILM_FILE.length - 1) : null;
}

/** The timelines the film in `folder` holds ([] when it cannot be read). @param {string} root @param {string} folder */
const nestsOf = async (root, folder) => nestedTimelines(await readFile(join(root, filmOf(folder)), 'utf8').catch(() => ''), folder);

/** The folders under timelines/ that hold a film, as `timelines/<name>`. @param {string} root */
async function timelineFolders(root) {
  const entries = await readdir(join(root, TIMELINES), { withFileTypes: true }).catch(() => []);
  const folders = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = `${TIMELINES}/${entry.name}`;
    if (await access(join(root, folder, FILM_FILE)).then(() => true, () => false)) folders.push(folder);
  }
  return folders;
}

/**
 * The project's timelines in the order kept (the main one first unless it was moved; one made outside the editor, an
 * agent's, after them by name). `mainName`: what the main one is called when it was never named.
 * Their folder and name suffice for export selection. Reading a film's nested clips belongs to the editor view.
 * @param {string} root @param {string} [mainName] @returns {Promise<Omit<Timeline, 'nests'>[]>}
 */
export async function timelineEntries(root, mainName = '') {
  /* only to be listed: while the names cannot be read, the folders' stand in */
  return entriesOf(root, await readIndex(root).catch(() => ({ names: {}, order: [] })), mainName);
}

/** timelineEntries, by the names and order in `index`. @param {string} root @param {TimelineIndex} index @param {string} [mainName] @returns {Promise<Omit<Timeline, 'nests'>[]>} */
async function entriesOf(root, index, mainName = '') {
  return tabsOf(index, await timelineFolders(root)).map((folder) => (folder === ''
    ? { folder: '', name: index.main ?? mainName, main: true }
    : { folder, name: index.names[folder] ?? folder.slice(TIMELINES.length + 1), main: false }));
}

/** The tabs' order: as `index` has it, those of `folders` it does not say after, by name. @param {TimelineIndex} index @param {string[]} folders */
function tabsOf(index, folders) {
  const kept = index.order.filter((f) => f === '' || folders.includes(f));
  if (!kept.includes('')) kept.unshift('');
  const rest = folders.filter((f) => !kept.includes(f)).sort((a, b) => (index.names[a] ?? a).localeCompare(index.names[b] ?? b, undefined, { numeric: true }));
  return [...kept, ...rest];
}

/** Each timeline and the films it uses as nested clips. @param {string} root @param {string} [mainName] @returns {Promise<Timeline[]>} */
export async function listTimelines(root, mainName = '') {
  const all = await timelineEntries(root, mainName);
  return Promise.all(all.map(async (t) => ({ ...t, nests: await nestsOf(root, t.folder) })));
}

/** `folder` as one of the project's timelines (`timelines/<name>`), or an error. @param {string} root @param {unknown} folder */
async function knownFolder(root, folder) {
  const f = String(folder ?? '');
  if (!(await timelineFolders(root)).includes(f)) throw new TimelineError('that timeline is not in this project', 404);
  return f;
}

/** Each edit reads the index once, before touching any films. Keep another request from
 * writing a different index in the meantime. Other projects are independent.
 * @type {Map<string, Promise<unknown>>}
 */
const writing = new Map();
/** @template {unknown[]} A @template T @param {(root: string, ...args: A) => Promise<T>} edit */
function serialized(edit) {
  return async (/** @type {string} */ root, /** @type {A} */ ...args) => {
    const key = resolve(root);
    const write = () => edit(root, ...args);
    const done = (writing.get(key) ?? Promise.resolve()).then(write, write);
    writing.set(key, done);
    try { return await done; }
    finally { if (writing.get(key) === done) writing.delete(key); }
  };
}

export const createTimeline = serialized(create);
export const publishTimeline = serialized(publish);
export const renameTimeline = serialized(rename);
export const deleteTimeline = serialized(remove);
export const orderTimelines = serialized(reorder);
export const makeMainTimeline = serialized(makeMain);

/** Keep a copy byte-for-byte, distinguishing a missing file from one held open. @param {string} path */
async function optionalBytes(path) {
  try { return await whenFree(() => readFile(path)); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
}

/** Read all the settings, markers and subtitles before creating or replacing a film. @param {string} dir */
const stateOf = (dir) => Promise.all(OWN_STATE.map((file) => optionalBytes(join(dir, file))));

/** The caller has exclusively reserved this folder. Only keep it if the tab was saved too.
 * @param {string} root @param {string} folder @param {string} text
 * @param {(Buffer | null)[] | null} state @param {TimelineIndex} index
 */
async function finishNew(root, folder, text, state, index) {
  const dir = join(root, folder);
  forgetPersonEdits(dir);
  /* another timeline may have been in a folder of this name, here or where someone else works on the film */
  index.came = { ...index.came, [folder]: `${folder}#${randomBytes(4).toString('hex')}` };
  try {
    for (const [i, data] of (state ?? []).entries()) {
      if (data === null) continue;
      await mkdir(join(dir, '.openfilm'), { recursive: true });
      await writeAtomic(join(dir, OWN_STATE[i]), data);
    }
    /* The film goes last through Studio's journal, so it belongs to the person creating it. */
    await writeAtomic(join(dir, FILM_FILE), text);
    await writeIndex(root, index);
    return folder;
  } catch (error) {
    await removeFile(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A copy's graphics are its own: each page its clips play gets a copy beside it (`title.html` → `title 2.html`), so what
 * is changed in one timeline's is not changed in the other's. Clips on one page there are on one page here. Answers the
 * film's text naming them, and takes them away again (`undo`) when the timeline is not made after all.
 * @param {string} root @param {string} folder @param {string} text the film, as it reads from `folder`
 */
async function ownGraphics(root, folder, text) {
  /** @type {Map<string, string>} by their places in the project */
  const pages = new Map();
  const at = (/** @type {string} */ src) => (isGraphic(src) ? srcOutOf(decoded(src.split(/[?#]/)[0]), folder) : '');
  const doc = readFilmFile(text).doc;
  const undo = async () => { for (const page of pages.values()) await removeFile(join(root, page), { force: true }); };
  try {
    for (const { src } of doc?.tracks.flatMap((track) => track.clips) ?? []) {
      const from = at(src);
      if (!from || from.startsWith('../') || pages.has(from) || !existsSync(join(root, from))) continue;
      const ext = extname(from), stem = from.slice(0, -ext.length), folderName = stem.split('/').at(-2);
      /* a scene in its own folder is called after the folder, and so is its copy */
      const named = stem.endsWith('/index') ? `${stem.slice(0, -'index'.length)}${folderName}` : stem.replace(/ \d+$/, '');
      for (let n = 2; !pages.has(from); n++) {
        const to = `${named} ${n}${ext}`;
        const free = await copyFile(join(root, from), join(root, to), constants.COPYFILE_EXCL).then(() => true, (error) => { if (error.code === 'EEXIST') return false; throw error; });
        if (free) pages.set(from, to);
      }
    }
  } catch (error) { await undo(); throw error; }
  return {
    undo,
    text: pages.size ? rewriteFilmResources(text, (src) => {
      const to = pages.get(at(src));
      return to ? srcInto(escaped(to), folder) + src.slice(src.split(/[?#]/)[0].length) : src;
    }, (css) => css) : text,
  };
}

/**
 * A new timeline called `name`: blank (`from` undefined: the main film's head, so its stage and styles, and no clips),
 * or a copy of the timeline in `from` ('' the main one) with its settings and markers. Returns its folder.
 * @param {string} root @param {{ name: unknown, from?: string | null }} o
 */
async function create(root, { name, from = null }) {
  const named = timelineName(name);
  const folders = await timelineFolders(root);
  if (folders.length + 1 >= TIMELINES_MAX) throw new TimelineError(`a project has ${TIMELINES_MAX} timelines at most`, 409);
  const source = from === null || from === undefined ? null : from === '' ? '' : await knownFolder(root, from);
  const stem = folderStem(named);
  let folder = `${TIMELINES}/${stem}`;
  for (let n = 2; existsSync(join(root, folder)); n++) folder = `${TIMELINES}/${stem}-${n}`;
  /* names that cannot be read: said before anything is made */
  const index = await readIndex(root);
  let text;
  if (source === null) {
    /* the main film's head (its stage, styles and fonts) only when main reads whole in strict UTF-8; else a clean head */
    const mainBytes = await optionalBytes(join(root, FILM_FILE));
    const mainRead = mainBytes?.length ? readFilmUtf8(mainBytes) : null;
    const main = mainRead?.doc ? mainRead.text : '';
    const head = main ? main.slice(0, Math.max(0, main.search(/<body\b/i))) : '';
    text = head ? `${movedFilmText(head, '', folder)}<body>\n</body>\n</html>\n` : '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n</body>\n</html>\n';
  } else {
    const sourceRead = readFilmUtf8(await readFile(join(root, source, FILM_FILE)));
    if (!sourceRead.doc) throw new TimelineError(`cannot copy a timeline whose film.html cannot be read: ${sourceRead.problems.slice(0, 3).join(' ')}`, 422);
    text = movedFilmText(sourceRead.text, source, folder);
  }
  const newDoc = text.trim() ? readFilmFile(text) : null;
  if (!newDoc?.doc) throw new TimelineError(`the new timeline cannot be read as a film: ${(newDoc?.problems ?? []).slice(0, 3).join(' ')}`, 422);
  const state = source === null ? null : await stateOf(join(root, source));
  await mkdir(join(root, TIMELINES), { recursive: true });
  /* Never clean up an existing folder if another editor just claimed the name. */
  try { await mkdir(join(root, folder)); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') throw new TimelineError('that timeline is there already', 409);
    throw error;
  }
  index.names[folder] = named;
  index.order = [...index.order.filter((f) => f !== folder && (f === '' || folders.includes(f))), folder];
  if (source === null) return finishNew(root, folder, text, state, index);
  const graphics = await ownGraphics(root, folder, text).catch(async (error) => { await rmdir(join(root, folder)); throw error; });
  return finishNew(root, folder, graphics.text, state, index).catch(async (error) => { await graphics.undo(); throw error; });
}

/** Publish a validated cross-project copy. Reserve a fresh folder even when another editor
 * created a timeline of the same name while media was being copied. The film is written last,
 * through the same journal as a new blank timeline.
 * @param {string} root @param {string} name @param {string} staged @param {string} text
 */
async function publish(root, name, staged, text) {
  const published = readFilmFile(text);
  if (!text.trim() || !published.doc) throw new TimelineError(`the film to copy cannot be read: ${published.problems.slice(0, 3).join(' ') || 'film.html is empty'}`, 422);
  const index = await readIndex(root);
  const entries = await entriesOf(root, index);
  if (entries.length >= TIMELINES_MAX) throw new TimelineError(`a project has ${TIMELINES_MAX} timelines at most`, 409);
  const state = await stateOf(staged);
  await mkdir(join(root, TIMELINES), { recursive: true });
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : ` (${n})`;
    const named = name.slice(0, 40 - suffix.length) + suffix;
    if (entries.some(t => t.name === named)) continue;
    const folder = TIMELINES + '/' + folderStem(named);
    try { await mkdir(join(root, folder)); }
    catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'EEXIST') continue;
      throw e;
    }
    index.names[folder] = named;
    index.order = [...entries.map(t => t.folder), folder];
    return finishNew(root, folder, text, state, index);
  }
}

/** What the timeline in `folder` ('' the main one) is called, now `name`. @param {string} root @param {string} folder @param {unknown} name */
async function rename(root, folder, name) {
  const named = timelineName(name);
  const index = await readIndex(root);
  if (folder === '') index.main = named;
  else index.names[await knownFolder(root, folder)] = named;
  await writeIndex(root, index);
}

/**
 * The timeline in `folder` deleted, with what is in it (its film, its own settings and parts); the main one is never
 * deleted. Returns the id Studio knew it by ('' none), for Studio to forget it.
 * @param {string} root @param {string} folder
 */
async function remove(root, folder) {
  const f = await knownFolder(root, folder);
  const id = (await readStore(join(root, f, '.openfilm', 'id')) ?? '').trim();
  /* names that cannot be read: said before anything is deleted */
  const index = await readIndex(root);
  delete index.names[f];
  if (index.came) delete index.came[f];
  index.order = index.order.filter((x) => x !== f);
  /* A hidden sibling on the same disk keeps even the timeline's nested parts until the index commits. */
  const dir = join(root, f);
  const aside = tempPath(join(root, TIMELINES, '.deleted'));
  /* files in its folder that another film uses (a copy of it, or what was this timeline before it was made the main
     one) stay where they are: only its film and that film's state go */
  const goes = await usedElsewhere(root, f) ? [FILM_FILE, '.openfilm'] : null;
  /** @type {string[]} */
  const gone = [];
  const back = async () => {
    if (!goes) return whenFree(() => move(aside, dir));
    for (const name of gone) await whenFree(() => move(join(aside, name), join(dir, name)));
    await removeFile(aside, { recursive: true, force: true });
  };
  if (!goes) await whenFree(() => move(dir, aside));
  try {
    if (goes) await mkdir(aside);
    for (const name of goes ?? []) {
      if (!await stat(join(dir, name)).catch(() => null)) continue;
      await whenFree(() => move(join(dir, name), join(aside, name)));
      gone.push(name);
    }
    await writeIndex(root, index);
  } catch (error) {
    await back();
    throw error;
  }
  forgetPersonEdits(dir);
  await removeFile(aside, { recursive: true, force: true }).catch(cleanupFailed);
  return id;
}

/**
 * Whether a film of the project other than the timeline in `folder` names a file that timeline's folder keeps (not its
 * film: a timeline deleted while it is a clip of another is missing there, as the person is told).
 * ponytail: the films alone are read; a page of theirs that loads from that folder by itself is not seen.
 * @param {string} root @param {string} folder
 */
async function usedElsewhere(root, folder) {
  const parts = await readdir(join(root, 'parts')).catch(() => /** @type {string[]} */ ([]));
  for (const other of ['', ...await timelineFolders(root), ...parts.map((name) => `parts/${name}`)]) {
    if (other === folder) continue;
    const text = await readFile(join(root, filmOf(other)), 'utf8').catch(() => '');
    let used = false;
    const see = (/** @type {string} */ src, literal = false) => {
      const at = srcOutOf(literal ? src : decoded(src.replace(/[?#].*$/, '')), other);
      if (at.startsWith(`${folder}/`) && at !== filmOf(folder) && existsSync(join(root, at))) used = true;
      return src;
    };
    if (text) rewriteFilmResources(text, (src) => see(src), (css, quote) => movedCss(css, quote, see));
    if (used) return true;
  }
  return false;
}

/** The timelines' tabs in `order` (their folders, '' the main one, which may be moved too). @param {string} root @param {unknown} order */
async function reorder(root, order) {
  const folders = await timelineFolders(root);
  const index = await readIndex(root);
  index.order = [...new Set((Array.isArray(order) ? order : []).filter((f) => typeof f === 'string' && (f === '' || folders.includes(f))))];
  await writeIndex(root, index);
}

/** Cleanup after commit cannot undo an edit. @param {Error} error */
function cleanupFailed(error) { console.warn('Studio could not remove a timeline staging file', error.message); }

/** Keep the originals on disk until the tab names are in place. Restoring them by rename
 * also works when the write failed because the disk ran out of space.
 * @param {string} root @param {TimelineIndex} index
 * @param {{path: string, before: Buffer | null, after: Buffer | null}[]} changes
 */
async function swapFiles(root, index, changes) {
  /** @type {{path: string, backup: string | null, after: Buffer | null}[]} */
  const placed = [];
  /** @type {Set<string>} */
  const cleanup = new Set();
  /** @type {Set<string>} */
  const made = new Set();
  try {
    for (const { path, before, after } of changes) {
      if (before === after || (before && after && before.equals(after))) continue;
      const backup = before ? tempPath(path) : null;
      if (backup && before) {
        const file = await open(backup, 'wx');
        cleanup.add(backup);
        try { await file.writeFile(before); }
        finally { await file.close(); }
      }
      if (after === null) await removeFile(path, { force: true });
      else {
        if (before === null && await mkdir(dirname(path), { recursive: true })) made.add(dirname(path));
        await writeAtomic(path, after);
      }
      placed.push({ path, backup, after });
    }
    await writeIndex(root, index);
  } catch (error) {
    const failures = [];
    for (const { path, backup, after } of placed.reverse()) {
      if (backup) cleanup.delete(backup);
      try {
        /* An external editor may have written newer work. Leave the backup beside it in that case. */
        const current = await optionalBytes(path);
        if (after ? !current?.equals(after) : current !== null) throw new Error(`file changed during timeline recovery: ${path}`);
        if (backup) await replaceFile(backup, path);
        else await removeFile(path, { force: true });
      } catch (failure) { failures.push(failure); }
    }
    for (const dir of made) await rmdir(dir).catch(cleanupFailed);
    if (failures.length) throw new AggregateError([error, ...failures], 'Timeline recovery incomplete. Original files kept beside affected files.');
    throw error;
  } finally {
    for (const backup of cleanup) await removeFile(backup, { force: true }).catch(cleanupFailed);
  }
}

/**
 * The timeline in `folder` made the main one: the two films swap folders (each one's files named again from where it is
 * now), with their settings, markers and names, and their tabs' places, so each tab stays where it was under its name;
 * only which one is the main one changes. What was the main film is in that timeline's folder now. `mainName`: what
 * the main one is called when it was never named (the editor's "Timeline 01"), for it keeps its name in its new folder.
 * @param {string} root @param {string} folder @param {string} [mainName]
 */
async function makeMain(root, folder, mainName = '') {
  const f = await knownFolder(root, folder);
  /* where each tab is now: each film keeps its place (and its name) as it moves to the other's folder */
  const index = await readIndex(root);
  const places = tabsOf(index, await timelineFolders(root));
  const [mainBuf, otherBuf] = await Promise.all([readFile(join(root, FILM_FILE)), readFile(join(root, f, FILM_FILE))]);
  const mainRead = readFilmUtf8(mainBuf), otherRead = readFilmUtf8(otherBuf);
  /* both films and every reference rewrite must still read (strict UTF-8) before anything on disk is touched */
  for (const [label, checked] of /** @type {Array<[string, ReturnType<typeof readFilmUtf8>]>} */ ([['main', mainRead], [f, otherRead]])) {
    if (!checked.doc) throw new TimelineError(`cannot swap with ${label} whose film.html cannot be read: ${checked.problems.slice(0, 3).join(' ')}`, 422);
  }
  /** @type {Map<string, Buffer>} */
  const others = new Map();
  for (const folder of places) {
    const bytes = folder === '' || folder === f ? null : await optionalBytes(join(root, filmOf(folder)));
    if (bytes) others.set(folder, bytes);
  }
  const texts = new Map([['', mainRead.text], [f, otherRead.text], ...[...others].map(([folder, bytes]) => /** @type {[string, string]} */ ([folder, bytes.toString('utf8')]))]);
  const now = movedFilms(texts, swap(f));
  const extraWrites = [];
  for (const [folder, text] of now) {
    /* the two that move could be read before they were (above), so they must be after */
    const base = others.has(folder) ? texts.get(folder) ?? '' : null;
    if ((base === null || readFilmFile(base).doc) && !readFilmFile(text).doc) throw new TimelineError(`making the main one would break ${filmOf(folder)}`, 422);
    if (base !== null && text !== base) extraWrites.push({ path: join(root, filmOf(folder)), before: others.get(folder) ?? null, after: Buffer.from(text) });
  }
  /* Read all settings, markers and subtitles before replacing either film. */
  const [mainState, otherState] = await Promise.all([stateOf(root), stateOf(join(root, f))]);
  const films = [
    { path: join(root, FILM_FILE), before: mainBuf, after: Buffer.from(/** @type {string} */ (now.get(''))) },
    { path: join(root, f, FILM_FILE), before: otherBuf, after: Buffer.from(/** @type {string} */ (now.get(f))) },
    ...extraWrites,
  ];
  await swapFiles(root, movedIndex(index, places, swap(f), mainName), [
    ...OWN_STATE.map((file, i) => ({ path: join(root, file), before: mainState[i], after: otherState[i] })),
    ...OWN_STATE.map((file, i) => ({ path: join(root, f, file), before: otherState[i], after: mainState[i] })),
    ...films,
  ]);
  /* A failed swap still owns its edits. Only invalidate a film once its replacement has committed. */
  for (const film of films) forgetFilm(dirname(film.path));
}

/** The files of the project that a film in `folder` names, by path. @param {string} text @param {string} folder */
const namedIn = (text, folder) => new Set([...text.matchAll(/\ssrc=(["'])([^"'#?]+)[^"']*\1/g)].map(([, , src]) => srcOutOf(decoded(src), folder)));

/** The timeline in `f` and the main one in each other's folder. @param {string} f */
const swap = (f) => new Map([['', f], [f, '']]);

/**
 * The project's films (their texts, by folder: '' the main one's) as they read once those in `to` are in the folder it
 * says: their files named again from there, and the clips that play them following them. `along`: the files that moved
 * with their timeline, by path, which it names as before.
 * @param {Map<string, string>} texts @param {Map<string, string>} to @param {Map<string, string>} [along] @returns {Map<string, string>}
 */
function movedFilms(texts, to, along = new Map()) {
  const films = new Map([...to].map(([from, at]) => [filmOf(from), filmOf(at)]));
  return new Map([...texts].map(([folder, text]) => {
    const now = to.get(folder) ?? folder, own = (/** @type {string} */ path) => path.startsWith(`${folder}/`);
    const whole = now !== folder && [...along.keys()].some(own) && ![...namedIn(text, folder)].some((path) => own(path) && !along.has(path));
    return [now, repointedFilms(whole ? text : movedFilmText(text, folder, now), now, whole ? films : new Map([...films, ...along]))];
  }));
}

/**
 * The names, order (`places`: the tabs as they are) and origins once the timelines in `to` are in the folder it says. The
 * tabs stay where they were, each film's under its name as its tab says it (one never named: its folder's, the main one's
 * as the editor calls it, `mainName`): making one the main one renames nothing (River, 2026-12-02).
 * @param {TimelineIndex} index @param {string[]} places @param {Map<string, string>} to @param {string} [mainName] @returns {TimelineIndex}
 */
function movedIndex(index, places, to, mainName = '') {
  const { main: was, came: before, ...rest } = index, names = { ...index.names }, came = { ...before };
  let main = to.has('') ? undefined : was;
  for (const from of to.keys()) { delete names[from]; delete came[from]; }
  for (const [from, at] of to) {
    const name = from ? index.names[from] ?? from.slice(TIMELINES.length + 1) : was ?? (mainName ? timelineName(mainName) : undefined);
    if (!at) main = name; else if (name !== undefined) names[at] = name;
    if (cameOf(index, from) !== at) came[at] = cameOf(index, from); else delete came[at];
  }
  /* said, also when it is where it was at first: else it would be a list that does not know (cameAgain) */
  if (before || Object.keys(came).length) came[''] ??= '';
  return { ...rest, ...(main === undefined ? {} : { main }), names, order: [...new Set(places.map((at) => to.get(at) ?? at))], ...(before || Object.keys(came).length ? { came } : {}) };
}

/** Which timeline is in `folder`: where it was at first. @param {TimelineIndex} index @param {string} folder */
const cameOf = (index, folder) => index.came?.[folder] ?? folder;

/** A version's files, to read. @typedef {{ paths: string[], read: (path: string) => Promise<string | null> }} Side */

/** The folder of each timeline of a side, by which one it is. @param {Side} side @param {TimelineIndex} index @returns {Map<string, string>} */
function whereOf({ paths }, index) {
  const out = new Map();
  for (const path of paths) {
    const folder = path === FILM_FILE ? '' : TIMELINE_FILM.exec(path)?.[1];
    if (folder === undefined) continue;
    let which = cameOf(index, folder);
    /* a folder copied by hand says it is the one it was copied from */
    while (out.has(which)) which += '#';
    out.set(which, folder);
  }
  return out;
}

/**
 * Which timeline is in each folder of a side whose list does not say it: an OpenFilm that does not know this wrote it, or it
 * is from before one was moved. It is the one that is there by `own`, unless its clips are clearly those of another of `by`.
 * One that has both the name and the place of one that never moved is that, whatever is in it, and when none ever did only one
 * of its name can be another: two versions of one cut have most clips in common, and a clip's id is only its file's name.
 * ponytail: one made there with all else new, made the main one, and the old main one deleted, is taken for the old one,
 * and asked about as that; so are two versions of one cut that were swapped there and both edited, each for the other.
 * @param {Side} side @param {TimelineIndex} index @param {Side} by @param {TimelineIndex} was @param {(folder: string) => string} own
 * @param {boolean} [began]   `side` is what `by` was made from @returns {Promise<Record<string, string>>}
 */
async function cameAgain(side, index, by, was, own, began = false) {
  const called = (/** @type {TimelineIndex} */ of, /** @type {string} */ folder) => (folder ? of.names[folder] ?? folder.slice(TIMELINES.length + 1) : of.main ?? '');
  /* its clips: which they are, and as they are written, but for where the film is */
  const clips = async (/** @type {Side} */ of, /** @type {string} */ folder) => {
    const tags = [...(await of.read(filmOf(folder)) ?? '').matchAll(/<[^>]*\sid="([^"]*)"[^>]*>/g)];
    return { folder, ids: new Set(tags.map(([, id]) => id)), tags: new Set(tags.map(([tag]) => tag.replaceAll('../', ''))) };
  };
  const both = (/** @type {Set<string>} */ a, /** @type {Set<string>} */ b) => [...a].filter((x) => b.has(x)).length;
  /** where each one is, by which it is: what the list does say stays @type {Map<string, string>} */
  const got = new Map(Object.entries(index.came ?? {}).map(([folder, which]) => [which, folder]));
  const folders = [...whereOf(side, { ...index, came: undefined }).values()], places = whereOf(by, was), here = folders.filter((folder) => index.came?.[folder] === undefined);
  const [now, then] = await Promise.all([Promise.all(here.map((folder) => clips(side, folder))), Promise.all([...places].filter(([which]) => !got.has(which)).map(async ([which, folder]) => ({ which, ...await clips(by, folder) })))]);
  /* a new one's own mark is no move */
  const stayed = (/** @type {string} */ folder, /** @type {string} */ which) => which === folder || which.startsWith(`${folder}#`);
  const there = new Set(places.values()), any = Object.entries(was.came ?? {}).some(([folder, which]) => !stayed(folder, which));
  const pairs = now.flatMap((a) => then.flatMap((b) => {
    const its = own(a.folder) === b.which, named = called(index, a.folder) === called(was, b.folder), ids = both(a.ids, b.ids) / (Math.min(a.ids.size, b.ids.size) || 1);
    /* one goes to a new folder only by changing places with what is in its own then; and one whose first folder is not there yet is new,
       as is one made in Studio in a folder of that name, in a list that says or of another name */
    const apart = a.folder !== b.folder && !there.has(a.folder) && !folders.includes(b.folder), later = began && (!folders.includes(b.which.split('#')[0]) || (b.which.includes('#') && Boolean(index.came || !named)));
    if (!its && (ids <= 0.5 || (!any && !named) || apart || later)) return [];
    return [{ at: a.folder, which: b.which, like: its && named && (began || stayed(b.folder, b.which)) ? Infinity : ids + 2 * both(a.tags, b.tags) / (a.tags.size + b.tags.size || 1) + (its ? 0.5 : 0) + (named ? 0.25 : 0) }];
  }));
  /** @type {Set<string>} */
  const found = new Set();
  for (const { at, which } of pairs.sort((a, b) => (a.like === b.like ? 0 : b.like - a.like))) if (!found.has(at) && !got.has(which)) { found.add(at); got.set(which, at); }
  /* one that is like none is the one of its folder, or, when that is elsewhere, the one of the folder it is in */
  for (const folder of here) {
    if (found.has(folder)) continue;
    let which = own(folder);
    for (const seen = new Set(); got.has(which);) { which = seen.has(which) ? `${which}#` : (seen.add(which), own(/** @type {string} */ (got.get(which)))); }
    got.set(which, folder);
  }
  const came = { ...index.came };
  for (const [which, folder] of got) if (which !== folder) came[folder] = which;
  return Object.keys(came).length ? { '': '', ...came } : came;
}

/**
 * Two people's films, and the one both started from, with each timeline in the same folder in all three: making another one
 * the main one swaps the folders of two films, and a new one may be where one that was deleted was; what the other person
 * did in any of them has to follow it. They are laid out as theirs are when they moved any, else as ours; one that has no
 * place there gets a folder of its own, with all that is in its folder. Two new ones of one name stay as they are
 * (history-join.mjs apart). Others (versions from before) are laid out as those are.
 * → for each the texts that are others then, by path (null: none there), and the files that are elsewhere; and where the
 * timeline in a folder is in one of the sides as it was. Null: nobody moved any, or it cannot be told.
 * @param {Side[]} all   what both started from, ours, theirs, and the same three of each sync that was taken back
 * @returns {Promise<{ sides: { texts: Map<string, string | null>, files: Map<string, string> }[], at: (side: number, folder: string) => string } | null>}
 */
export async function alignedTimelines(all) {
  const index = await Promise.all(all.map(async ({ read }) => indexIn(await read(INDEX))));
  /* whoever moves one says so of the main one; one that does not, though another version does, may not know of it: its list is written then */
  const unsaid = index.map((of) => of.came?.[''] === undefined);
  const says = [2, 1].find((i) => !unsaid[i]) ?? [2, 1].find((i) => Object.keys(index[i].came ?? {}).length);
  if (unsaid[0] && says) index[0].came = await cameAgain(all[0], index[0], all[says], index[says], (folder) => folder, true);
  const known = new Set(whereOf(all[0], index[0]).values());
  for (const i of index.keys()) {
    if (!i || !unsaid[i]) continue;
    const came = await cameAgain(all[i], index[i], all[0], index[0], (folder) => (known.has(folder) ? cameOf(index[0], folder) : folder));
    unsaid[i] = Boolean(index[0].came || Object.keys(came).length);
    if (unsaid[i]) index[i].came = came;
  }
  /* one that both have and what they began with has not is two new ones of one name: told apart, once one of them was made the main one, or both were */
  const [old, own, other] = all.map((side, i) => whereOf(side, index[i]));
  for (const [which, folder] of own) {
    const its = other.get(which);
    if (which.includes('#') || old.has(which) || its === undefined || (its === folder && (folder || await all[1].read(FILM_FILE) === await all[2].read(FILM_FILE)))) continue;
    const mark = `${which}#${randomBytes(4).toString('hex')}`;
    /* ours, now and in each sync taken back */
    for (const [i, side] of all.entries()) {
      const at = i % 3 === 1 ? whereOf(side, index[i]).get(which) : undefined;
      if (at !== undefined) { index[i].came = { '': '', ...index[i].came, [at]: mark }; unsaid[i] = true; }
    }
  }
  const where = all.map((side, i) => whereOf(side, index[i])), [base, ours, theirs] = where;
  /* a disk may take two names that differ by capitals or accents for one */
  const plain = (/** @type {string} */ folder) => folder.normalize('NFC').toLowerCase();
  const there = new Map([...base].map(([which, folder]) => [plain(folder), which]));
  const moved = (/** @type {Map<string, string>} */ side) => [...side].some(([which, folder]) => (base.get(which) ?? folder) !== folder || (there.get(plain(folder)) ?? which) !== which);
  /* no timeline in two folders, no folder with two */
  const [spots, held] = [new Map(), new Map()], first = (/** @type {Map<string, string>} */ of, /** @type {string} */ key, /** @type {string} */ is) => { if (!of.has(key)) of.set(key, is); return of.get(key) === is; };
  if (where.map((side) => [...side].every(([which, folder]) => first(spots, which, folder) && first(held, plain(folder), which))).every(Boolean) && !unsaid.some((is, i) => i && is)) return null;
  const as = moved(theirs) ? theirs : ours, to = new Map(as);
  const taken = new Map([...as].map(([which, folder]) => [plain(folder), which]));
  /** the timelines whose folder goes with them: all in it that is theirs */
  const whole = new Set();
  const named = new Set(all.flatMap(({ paths }) => paths.map((path) => plain(path.split('/').slice(0, 2).join('/')))));
  for (const [i, side] of where.entries()) for (const [which, folder] of side) {
    if (to.has(which)) continue;
    const other = taken.get(plain(folder));
    if (other === undefined) taken.set(plain(folder), which);
    let at = folder;
    if (other !== undefined && (!folder || base.has(which) || base.has(other) || side.has(other))) {
      const stem = folder || `${TIMELINES}/${folderStem(index[i].main ?? '')}`;
      for (let n = 2; ; n += 1) { at = `${stem}-${n}`; if (!taken.has(plain(at)) && !named.has(plain(at))) break; }
      taken.set(plain(at), which);
      whole.add(which);
    }
    to.set(which, at);
  }
  /* one that is in another folder in one of them, with what was in its own */
  const inside = (/** @type {Side} */ { paths }, /** @type {string} */ folder) => paths.filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1)).filter((rest) => rest !== FILM_FILE && !OWN_STATE.includes(rest));
  /* what each plays, and the compound clips in it do: made the main one, a timeline leaves its compound clips in its folder */
  const plays = await Promise.all(all.map(async ({ paths, read }, i) => new Map(await Promise.all([...where[i]].map(async ([which, folder]) => {
    const got = new Set([filmOf(folder)]);
    for (const path of got) if (path.endsWith(FILM_FILE) && paths.includes(path)) for (const name of namedIn(await read(path) ?? '', path.slice(0, -FILM_FILE.length - 1))) got.add(name);
    return /** @type {const} */ ([which, [...got].map((path) => (path.endsWith(`/${FILM_FILE}`) && !TIMELINE_FILM.test(path) ? path.slice(0, -FILM_FILE.length) : path))]);
  })))));
  const playing = (/** @type {number} */ i, /** @type {string} */ path) => [...plays[i]].filter(([, got]) => got.some((name) => path === name || (name.endsWith('/') && path.startsWith(name)))).map(([which]) => which);
  const another = (/** @type {number} */ i, /** @type {string} */ which, /** @type {string} */ path) => { const by = playing(i, path); return by.length > 0 && !by.includes(which); };
  /** What of its folder goes with a timeline to `at`: not what only others play, nor over what only others do there. @param {number} i @param {string} which @param {string} folder @param {string} at */
  const goes = (i, which, folder, at) => inside(all[i], folder).filter((rest) => !another(i, which, `${folder}/${rest}`) && !all.some((_, n) => another(n, which, `${at}/${rest}`)));
  for (const [i, side] of where.entries()) for (const [which, folder] of side) {
    const at = to.get(which);
    if (!folder || !at || at === folder || whole.has(which)) continue;
    /* what it has where it goes to, and what another one has where it was (its own there is the same thing) */
    const there = new Set(all.flatMap((other, n) => [...where[n].get(which) === at ? inside(other, at) : [], ...where[n].get(which) !== folder && [...where[n].values()].includes(folder) ? inside(other, folder).filter((rest) => !playing(n, `${folder}/${rest}`).includes(which)) : []]));
    if (goes(i, which, folder, at).some((rest) => there.has(rest))) whole.add(which);
  }
  const ways = where.map((side) => new Map([...side].flatMap(([which, folder]) => (to.get(which) === folder ? [] : [[folder, /** @type {string} */ (to.get(which))]]))));
  const along = where.map((side, i) => new Map([...side].flatMap(([which, folder]) => {
    const at = to.get(which);
    return folder && at && at !== folder && whole.has(which) ? goes(i, which, folder, at).map((rest) => /** @type {[string, string]} */ ([`${folder}/${rest}`, `${at}/${rest}`])) : [];
  })));
  const now = await Promise.all(all.map((side, i) => movedTimelines(side, index[i], ways[i], along[i])));
  /** @type {{ texts: Map<string, string | null>, files: Map<string, string> }[]} */
  const out = [];
  for (const [i, texts] of now.entries()) {
    if (!texts) return null;
    if ((i ? unsaid[i] : index[0].came) && !texts.has(INDEX)) texts.set(INDEX, indexText(index[i]));
    out.push({ texts, files: along[i] });
  }
  return { sides: out, at: (side, folder) => [...ways[side]].find(([, at]) => at === folder)?.[0] ?? folder };
}

/**
 * A film made of two people's work, where one deleted what the other's is kept of: a timeline that is there again has the
 * name it had (`base`: what both started from), and is the one it was, and when the main one is gone, the first of the others is made it.
 * When none is left, each deleted what the other kept: those stay.
 * → the texts that are others then, by path (null: none there); null: none is.
 * @param {Side} side @param {Side} base @returns {Promise<Map<string, string | null> | null>}
 */
export async function mendedTimelines(side, base) {
  const index = indexIn(await side.read(INDEX)), was = indexIn(await base.read(INDEX)), text = indexText(index);
  const folders = side.paths.flatMap((path) => TIMELINE_FILM.exec(path)?.[1] ?? []);
  for (const folder of ['', ...folders]) {
    if (!side.paths.includes(filmOf(folder)) || !base.paths.includes(filmOf(folder))) continue;
    if (folder) index.names[folder] ||= was.names[folder]; else index.main ||= was.main;
    if (cameOf(index, folder) !== cameOf(was, folder)) index.came = { ...index.came, [folder]: cameOf(was, folder) };
  }
  /** markers and settings of a timeline that is not in it @type {Map<string, string | null>} */
  const out = new Map();
  for (const path of side.paths) {
    const folder = path.startsWith(`${TIMELINES}/`) && path.split('/').slice(0, 2).join('/');
    if (folder && !folders.includes(folder) && OWN_STATE.includes(path.slice(folder.length + 1))) out.set(path, null);
  }
  if (side.paths.includes(FILM_FILE)) return (indexText(index) !== text ? out.set(INDEX, indexText(index)) : out).size ? out : null;
  const first = tabsOf(index, folders).find((folder) => folder);
  if (!first) {
    const all = base.paths.filter((path) => path === FILM_FILE || TIMELINE_FILM.test(path)).map((path) => path.slice(0, -FILM_FILE.length));
    const paths = [INDEX, ...all.flatMap((dir) => [FILM_FILE, ...OWN_STATE].map((file) => dir + file))].filter((path) => base.paths.includes(path));
    return new Map(await Promise.all(paths.map(async (path) => /** @type {[string, string | null]} */ ([path, await base.read(path)]))));
  }
  const now = await movedTimelines(side, index, new Map([[first, '']]));
  if (!now) return null;
  /* the markers and settings of the one that is gone */
  for (const file of OWN_STATE) { if (!now.has(file)) now.set(file, null); now.set(`${first}/${file}`, null); }
  return new Map([...out, ...now]);
}

const TIMELINE_FILM = new RegExp(`^(${TIMELINES}/[^/]+)/film\\.html$`);

/** The texts that are others, by path, once the timelines of `to` are in the folder it says (`along`: see movedFilms); null: one cannot be read. @param {Side} side @param {TimelineIndex} index @param {Map<string, string>} to @param {Map<string, string>} [along] */
async function movedTimelines({ paths, read }, index, to, along) {
  /** @type {Map<string, string | null>} */
  const changed = new Map();
  if (!to.size) return changed;
  /** @type {Map<string, string>} */
  const texts = new Map();
  for (const path of paths) {
    const folder = path === FILM_FILE ? '' : TIMELINE_FILM.exec(path)?.[1];
    if (folder === undefined) continue;
    const text = await read(path);
    if (text === null) return null;
    texts.set(folder, text);
  }
  const own = (/** @type {string} */ folder) => OWN_STATE.map((file) => (folder ? `${folder}/${file}` : file));
  for (const from of to.keys()) for (const path of [filmOf(from), ...own(from)]) changed.set(path, null);
  for (const [folder, text] of movedFilms(texts, to, along)) if (changed.has(filmOf(folder)) || text !== texts.get(folder) || [...to.values()].includes(folder)) changed.set(filmOf(folder), text);
  for (const [from, at] of to) for (const [i, path] of own(from).entries()) if (paths.includes(path)) changed.set(own(at)[i], await read(path));
  return changed.set(INDEX, indexText(movedIndex(index, tabsOf(index, [...texts.keys()].filter((folder) => folder)), to)));
}

/** Whether `path` (a folder of a project) is one of its timelines. @param {string} path */
export const isTimeline = async (path) => timelineOuter(path) !== resolve(path) && (await stat(join(path, FILM_FILE)).catch(() => null))?.isFile() === true;
