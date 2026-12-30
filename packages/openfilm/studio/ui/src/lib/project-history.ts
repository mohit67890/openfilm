/**
 * A project's version history as the Version history panel shows it, and the calls that change it
 * (studio/server/history.mjs). The dialog lists saved versions, plays their read-only snapshots, and shows the files
 * each changed. Restoring a version checks it out; what the project held is kept as a version by itself first, so
 * nothing asks the person to save, and what was restored can be taken back.
 *
 *   GET    /api/projects/:id/history[?limit=n]             → { status, versions, more, autoFailed? }
 *   GET    /api/projects/:id/history/versions/:commit      → { files, summary }: what that version changed
 *   GET    /api/projects/:id/history/versions/:commit/preview → { folder, doc, missing }: its read-only film
 *   GET    /api/projects/:id/history/size                  → { bytes, deleted, keepDays, until }: the room versions take
 *   POST   /api/projects/:id/history/save     { message? }  → { commit, unkept? }
 *   POST   /api/projects/:id/history/name     { commit, name }   a version's name, given or changed
 *   POST   /api/projects/:id/history/discard  { discard? }  → what could not be put back, and `before`
 *   POST   /api/projects/:id/history/checkout { commit, discard? }   the same
 *   POST   /api/projects/:id/history/files    { commit, paths, exact? }   those files alone, the same
 *   POST   /api/projects/:id/history/lost     { commit }   a file a plugin needs is missing: only it put back from it
 *   POST   /api/projects/:id/history/copy     { commit, name } → { project }
 *   POST   /api/projects/:id/history/delete   { commits }   move records to Deleted (current version protected)
 *   POST   /api/projects/:id/history/recover  { commits }   recover records without checking them out
 *   POST   /api/projects/:id/history/empty                  the deleted ones gone for good → { versions, bytes }
 *
 * While an action runs, the project's events say how far it is ({ type: 'history-progress' }: HistoryProgress); when
 * it is done, `{ type: 'history', moved? }` (`moved`: the folder's files changed). A refusal comes with a `code`
 * ('nothing', 'room', 'busy'…: historyErrorKey), which the panel says in its own words.
 */

export interface Counts { added: number; removed: number; edited: number }
/** A version's read-only folder, what the plugins show of it (their `preview` hooks: the film's `doc`), and its files gone. */
export interface VersionPreview { folder: string; doc: unknown; missing: string[]; [more: string]: unknown }
/** What changed, as the film tells it (see history.mjs Summary). */
export interface Summary { scenes: Counts; sounds: Counts; stage: boolean; other: boolean }
/** A file changed, by its path in the project, as git's status letters say it. */
export interface Change { path: string; change: 'added' | 'modified' | 'deleted' }
export interface HistoryStatus {
  /** the version checked out; null: none yet */
  head: string | null;
  /** the branch checked out; null: a version checked out on its own (git's detached HEAD) */
  branch: string | null;
  /** what the folder holds that the version checked out does not; null: nothing */
  changes: { count: number; summary: Summary; files: Change[] } | null;
  /** the folder has no film.html: there is nothing to save, and restoring a version brings back only film.html */
  lost?: string[];
}
/** How far an action is: `phase` reading the files, keeping media, writing files, updating the history, or (in bytes) media coming and going. */
export interface HistoryProgress { op: string; phase: 'scan' | 'store' | 'write' | 'migrate' | 'get' | 'send'; done: number; total: number }
/** A timeline a version changed: by its folder ('': the film's own), what it is called; `gone`: the version has it no more. */
export interface Part { folder: string; name: string; gone?: boolean }
/** What a version is (history.mjs Kind). */
export type VersionKind = 'named' | 'saved' | 'auto' | 'agent' | 'before-restore' | 'restore' | 'upgrade' | 'parked' | 'sync' | 'joined';
export interface Version {
  commit: string;
  parents: string[];
  at: number;
  kind: VersionKind;
  /** the person's message, or the name they gave it later; '' when it has none and is told by its kind */
  name: string;
  /** the version a 'restore' of an earlier edition brought back */
  restored: string | null;
  /** what it changed; null: an earlier edition's, which did not say */
  told: { files: number; summary: Summary; parts: Part[]; /** it took everyone back to an older version */ back?: true } | null;
  /** whose work it is, in a film that is shared; '': not said */
  by: string;
  /** the shared film has it (false too when the film is not shared) */
  shared: boolean;
}
/** Where a film is shared, and how many versions are to go there and to come from it; `undo`: the last sync can be taken back. */
/** `from`: whose the versions to come are; `parts`: the timelines they change, by name; `older`: the newest version, while an older one is shown. */
export interface Sharing { url: string; footage?: string; send: number; get: number; from: string[]; parts: string[]; takenBack?: TakenBack[]; undo: boolean; older?: string }
/** Who took everyone back to an older version, and in which timelines. */
export interface TakenBack { by: string; parts: string[] }
/** Someone who can open the shared film; `waiting`: invited, not there yet. */
export interface Person { login: string; me?: boolean; waiting?: boolean }
export interface People { people: Person[]; owner: boolean }
/** A timeline, or a file, two people changed (history-sync.mjs): `by`, who else; `gone`, the side that deleted it; `folder` and `mineFolder`, a timeline's, where theirs and ours can be watched. */
export interface Conflict { key: string; name: string; by: string; files: Array<{ path: string; mine: string | null; theirs: string | null }>; gone?: 'mine' | 'theirs'; folder?: string; mineFolder?: string }
/** `back`: everyone is taken back; `forward`: what was changed since going back is put on the newest version. */
export interface SyncHow { choices?: SyncChoice[]; back?: string; forward?: string }
export type SyncChoice = Conflict['files'][number] & { keep: 'mine' | 'theirs' };
/** What came of a sync: done (`renamed`: what both had added under one name, ours called so now; `replaced`: what one of us replaced, the old one called so now), or what has to be asked first. */
export type Synced = { sent: number; got: number; before: string | null; renamed?: Array<{ from: string; to: string; replaced?: true }>; takenBack?: TakenBack[] } | { conflicts: Conflict[]; mine: string; theirs: string } | { back: string; parts: string[] };
export interface HistoryState {
  status: HistoryStatus;
  versions: Version[];
  more: boolean;
  deletedCount: number;
  /** versions are to be saved on their own and cannot be at the moment: why (a code; '': none of its own); null: they can */
  autoFailed: string | null;
  /** what the versions are of: one timeline of the film (`part`, its name) or, null, all of it; `main`, what the film's own is called; null: a project with no film */
  scope: { part: string | null; main: string; parts: number } | null;
}
/** The room the versions take: all of them, the deleted ones; for how long a deleted one is kept (null: until the person empties them), and until when each. */
export interface HistorySize { bytes: number; deleted: number; keepDays: number | null; until: Record<string, number> }

const KINDS = new Set<VersionKind>(['named', 'saved', 'auto', 'agent', 'before-restore', 'restore', 'upgrade', 'parked', 'sync', 'joined']);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const counts = (raw: unknown): Counts => {
  const c = (raw ?? {}) as Record<string, unknown>;
  return { added: num(c.added), removed: num(c.removed), edited: num(c.edited) };
};
const summaryOf = (raw: unknown): Summary => {
  const s = (raw ?? {}) as Record<string, unknown>;
  return { scenes: counts(s.scenes), sounds: counts(s.sounds), stage: s.stage === true, other: s.other === true };
};
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const paths = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string' && !!p) : []);
const partList = (raw: unknown): Part[] => (Array.isArray(raw) ? raw : []).flatMap((p) => {
  const r = p as Record<string, unknown> | null;
  return r && typeof r.folder === 'string' ? [{ folder: r.folder, name: text(r.name), ...(r.gone === true ? { gone: true } : {}) }] : [];
});
const changeList = (raw: unknown): Change[] => (Array.isArray(raw) ? raw : []).flatMap((f) => {
  const r = f as Record<string, unknown> | null;
  if (!r || typeof r.path !== 'string') return [];
  return [{ path: r.path, change: r.change === 'added' || r.change === 'deleted' ? r.change : 'modified' }];
});

/** The server's answer, checked: anything unreadable is dropped rather than drawn as an empty row. */
export function normalizeHistory(raw: unknown): HistoryState | null {
  const body = raw as { status?: Record<string, unknown>; versions?: unknown; more?: unknown; deletedCount?: unknown; autoFailed?: unknown; scope?: Record<string, unknown> | null } | null;
  const s = body?.status;
  if (!s || typeof s !== 'object' || !Array.isArray(body.versions)) return null;
  const c = s.changes as Record<string, unknown> | null | undefined;
  const changes = c && typeof c === 'object' ? { count: num(c.count), summary: summaryOf(c.summary), files: changeList(c.files) } : null;
  const versions: Version[] = body.versions.flatMap((v) => {
    const r = v as Record<string, unknown> | null;
    if (!r || typeof r.commit !== 'string' || !r.commit) return [];
    const told = r.told as Record<string, unknown> | null | undefined;
    return [{
      commit: r.commit,
      parents: paths(r.parents),
      at: num(r.at),
      kind: KINDS.has(r.kind as VersionKind) ? r.kind as VersionKind : 'named',
      name: text(r.name),
      restored: typeof r.restored === 'string' && r.restored ? r.restored : null,
      told: told && typeof told === 'object' ? { files: num(told.files), summary: summaryOf(told), parts: partList(told.parts), ...(told.back === true ? { back: true as const } : {}) } : null,
      by: text(r.by),
      shared: r.shared === true,
    }];
  });
  return {
    status: { head: typeof s.head === 'string' ? s.head : null, branch: typeof s.branch === 'string' ? s.branch : null, changes, ...(Array.isArray(s.lost) && s.lost.length ? { lost: paths(s.lost) } : {}) },
    versions,
    more: body.more === true,
    deletedCount: Math.max(0, num(body.deletedCount)),
    autoFailed: typeof body.autoFailed === 'string' ? body.autoFailed : null,
    scope: body.scope ? { part: typeof body.scope.part === 'string' ? body.scope.part : null, main: text(body.scope.main), parts: num(body.scope.parts) } : null,
  };
}

/**
 * How a version is called, as a string key and what fills it: its message when it has one; else what kind of version
 * it is. A restore (an earlier edition's) names the version it brought back, by its message, else by when it was
 * saved (`at`), else (not in the list) says it was an earlier one.
 */
export function versionLabel(v: Version, all: readonly Version[]): { key: string; name?: string; at?: number } {
  if (v.name && v.kind !== 'parked') return { key: '', name: v.name };
  switch (v.kind) {
    case 'restore': {
      const from = all.find((x) => x.commit === v.restored);
      if (!from) return { key: 'versions.kindRestoreOlder' };
      return from.name && from.kind !== 'parked' ? { key: 'versions.kindRestore', name: from.name } : { key: 'versions.kindRestoreAt', at: from.at };
    }
    case 'parked': return { key: 'versions.kindParked', name: v.name };
    case 'auto': return { key: 'versions.kindAuto' };
    case 'agent': return { key: 'versions.kindAgent' };
    case 'before-restore': return { key: 'versions.kindBeforeRestore' };
    case 'upgrade': return { key: 'versions.kindUpgrade' };
    case 'sync': return v.by ? { key: 'versions.kindSyncBy', name: v.by } : { key: 'versions.kindSync' };
    case 'joined': return !v.told?.back ? { key: 'versions.kindJoined' } : v.by ? { key: 'versions.kindBackBy', name: v.by } : { key: 'versions.kindBack' };
    default: return { key: 'versions.kindSaved' };
  }
}

/** Two people's work put together, and no more. */
const onlyJoins = (v: Version) => v.kind === 'joined' && !v.told?.back;
/** Saved on its own while they worked, not by the person, who gave it no name since: drawn small in the list. */
export const isAutomatic = (v: Version) => !v.name && (v.kind === 'auto' || v.kind === 'agent' || v.kind === 'upgrade' || onlyJoins(v));

export const HISTORY_VERSION_TYPES = ['manual', 'auto', 'restore', 'other'] as const;
export type HistoryVersionType = typeof HISTORY_VERSION_TYPES[number];

/** `restore`: what was there before the person went back, or discarded their changes. */
export function historyVersionType(v: Version): HistoryVersionType {
  if (v.kind === 'auto' || v.kind === 'agent' || v.kind === 'upgrade' || onlyJoins(v)) return 'auto';
  if (v.kind === 'restore' || v.kind === 'before-restore') return 'restore';
  return v.kind === 'parked' ? 'other' : 'manual';
}

/** The versions a sync would send: those the project is made of that the shared film has not. */
export function notSent(versions: readonly Version[], head: string | null): Set<string> {
  const known = new Map(versions.map((v) => [v.commit, v]));
  const out = new Set<string>();
  const next = head ? [head] : [];
  for (let id = next.pop(); id; id = next.pop()) {
    const v = known.get(id);
    if (!v || v.shared || out.has(id)) continue;
    out.add(id);
    next.push(...v.parents);
  }
  return out;
}

/**
 * The versions worth a line: the ones that only put two people's work together say nothing the two do not, but for the one
 * in use, and any the person named.
 */
export const worthALine = (v: Version, head: string | null) => !onlyJoins(v) || v.commit === head || !!v.name;

/** Studio's own files of a film (markers, what its timelines are called, settings): told as one thing, never by their names. */
export const isStudioFile = (path: string) => /(^|\/)\.openfilm\//.test(path);

/** Filters affect the list only; the selected preview and the current editing entry remain independent. */
export function filterHistoryVersions(versions: readonly Version[], {
  types, namedOnly, search, textOf,
}: {
  types: ReadonlySet<HistoryVersionType>;
  namedOnly: boolean;
  search: string;
  textOf: (v: Version) => string;
}): Version[] {
  const fold = (s: string) => s.normalize('NFKC').toLocaleLowerCase();
  const terms = fold(search).trim().split(/\s+/).filter(Boolean);
  return versions.filter((v) => {
    if (!types.has(historyVersionType(v)) || (namedOnly && (!v.name || v.kind === 'parked'))) return false;
    const text = fold(textOf(v));
    return terms.every((term) => text.includes(term));
  });
}

/**
 * What changed, in parts to be said in turn: a string key, and the number that fills it. In the film's terms (its clips,
 * its sounds, its frame) when it has any to say, else by how many files did; [] when nothing is known.
 */
export function changeParts(summary: Summary | null | undefined, files = 0): Array<{ key: string; n: number }> {
  const out: Array<{ key: string; n: number }> = [];
  const say = (key: string, n: number) => { if (n > 0) out.push({ key: `versions.${key}`, n }); };
  if (summary) {
    say('clipsEdited', summary.scenes.edited);
    say('clipsAdded', summary.scenes.added);
    say('clipsRemoved', summary.scenes.removed);
    say('soundsEdited', summary.sounds.edited);
    say('soundsAdded', summary.sounds.added);
    say('soundsRemoved', summary.sounds.removed);
    if (summary.stage) say('stageChanged', 1);
  }
  if (!out.length) say('filesChanged', files);
  return out;
}

/** Words with a number in them: `{n}` filled, and, where a language has a form for one ("1 clip added|{n} clips added"), the one that fits. */
export function counted(words: string, n: number): string {
  const [one, many] = words.split('|');
  return (many === undefined || n === 1 ? one : many).replaceAll('{n}', String(n));
}

/** The languages that put no space between two sentences. */
const CLOSE = new Set(['zh-CN', 'ja']);
/** Several things said in one line, and several sentences after one another, as each language puts them. */
export const listed = (language: string, parts: readonly string[]) => parts.join(language === 'zh-CN' ? '，' : language === 'ja' ? '、' : ', ');
export const sentences = (language: string, parts: ReadonlyArray<string | null | undefined | false>) => parts.filter(Boolean).join(CLOSE.has(language) ? '' : ' ');

/** Timelines named in a sentence: the first `most` of them, then how many more there are. */
export const partNames = (t: (key: string) => string, language: string, names: readonly string[], most = 2) =>
  listed(language, [...names.slice(0, most).map((name) => name || t('versions.mainTimeline')), ...(names.length > most ? [t('versions.moreFiles').replace('{n}', String(names.length - most))] : [])]);

/** What waits at the shared film, in words: whose, how many versions, and (`many`: the film has several) of which timelines; '': nothing. */
export const newsText = (t: (key: string) => string, language: string, sharing: Sharing | null | undefined, many: boolean) =>
  listed(language, [
    ...(sharing?.get ? [counted(t('versions.news'), sharing.get).replace('{names}', () => listed(language, sharing.from ?? []) || t('versions.someone'))
      + (many && sharing.parts?.length ? ` (${partNames(t, language, sharing.parts)})` : '')] : []),
    ...(sharing?.takenBack ?? []).map((b) => backText(t, language, 'versions.newsBack', b)),
  ]);
/** Someone who took everyone back, told by the words at `key`. */
export const backText = (t: (key: string) => string, language: string, key: string, { by, parts }: TakenBack) =>
  t(key).replace('{name}', () => by || t('versions.someone')).replace('{names}', () => partNames(t, language, parts, 3));

/** How many days a deleted version can still be recovered: 0 on its last, null when no day was set. */
export function daysLeft(until: number | undefined, now = Date.now()): number | null {
  return until === undefined ? null : Math.max(0, Math.floor((until - now) / 86_400_000));
}

/** Some files named in a sentence, by their last part: the first `most` of them, then how many more there are (`more`: its words). */
export function fileNames(language: string, list: readonly string[], more: string, most = 3): string {
  const names = list.slice(0, most).map((p) => p.slice(p.lastIndexOf('/') + 1));
  if (list.length > most) names.push(more.replace('{n}', String(list.length - most)));
  return names.join(CLOSE.has(language) ? '、' : ', ');
}

/** A history call's outcome: done (with what came back), or refused with the server's `code` (`body`: what else it said). */
export type HistoryResult<T = Record<string, unknown>> = { ok: true; body: T } | { ok: false; status: number; code: string | null; body?: Record<string, unknown> };

async function call<T = Record<string, unknown>>(projectId: string, path: string, method = 'GET', json?: unknown): Promise<HistoryResult<T>> {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/history${path}`, {
      method,
      ...(json === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (res.ok) return { ok: true, body: body as T };
    return { ok: false, status: res.status, code: typeof body.code === 'string' ? body.code : null, body };
  } catch {
    return { ok: false, status: 503, code: null };
  }
}

/** A file a restore left in the folder because the trash would not take it: why, and the Recycle Bin's own answer when that is what refused. */
export interface Kept { path: string; error: string; recycle?: unknown }
/** A file that could not be written, or taken away: `linked`, it is in a folder linked from elsewhere, whose files are never written. */
export interface Failed { path: string; why?: 'linked'; error: string }
/**
 * What came of putting files back: media of that version found nowhere any more, files that could not be written, those
 * the trash would not take, and the version what was there was kept in (null: a version had it already).
 */
export interface Restored { missing?: string[]; failed?: Failed[]; kept?: Kept[]; before?: string | null }

export const historyApi = {
  /** `part`: one timeline of it, by its folder. */
  preview: (id: string, commit: string, part = '') => call<VersionPreview>(id, `/versions/${encodeURIComponent(commit)}/preview${part ? `?part=${encodeURIComponent(part)}` : ''}`),
  /** The history; null with `error`, the sentence for why not. */
  load: async (id: string, limit = 50, deleted = false): Promise<{ state: HistoryState | null; error: string | null }> => {
    const r = await call(id, `?limit=${limit}${deleted ? '&deleted=1' : ''}`);
    const state = r.ok ? normalizeHistory(r.body) : null;
    return { state, error: state ? null : r.ok ? 'versions.loadFailed' : loadErrorKey(r) };
  },
  versionChanges: async (id: string, commit: string): Promise<{ files: Change[]; summary: Summary } | null> => {
    const r = await call(id, `/versions/${commit}`);
    return r.ok ? { files: changeList(r.body.files), summary: summaryOf(r.body.summary) } : null;
  },
  size: async (id: string): Promise<HistorySize | null> => {
    const r = await call(id, '/size');
    if (!r.ok) return null;
    const until = Object.fromEntries(Object.entries((r.body.until ?? {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
    return { bytes: num(r.body.bytes), deleted: num(r.body.deleted), keepDays: typeof r.body.keepDays === 'number' ? r.body.keepDays : null, until };
  },
  save: (id: string, message: string) => call<{ commit: string; unkept?: string[] }>(id, '/save', 'POST', { message }),
  name: (id: string, commit: string, name: string) => call<{ commit: string; name: string }>(id, '/name', 'POST', { commit, name }),
  discard: (id: string, discard = false) => call<Restored>(id, '/discard', 'POST', { discard }),
  checkout: (id: string, commit: string, discard = false) => call<Restored & { commit: string }>(id, '/checkout', 'POST', { commit, discard }),
  /** `exact`: as that version has them, so one it does not have goes: a file put back is taken back with it */
  files: (id: string, commit: string, list: string[], exact = false) => call<Restored & { commit: string }>(id, '/files', 'POST', { commit, paths: list, exact }),
  /** film.html missing: only it put back, as the version has it; the other files are left as they are */
  restoreLost: (id: string, commit: string) => call<{ commit: string }>(id, '/lost', 'POST', { commit }),
  copy: (id: string, commit: string, name: string) => call<{ project: { id: string; name: string }; missing?: string[]; failed?: Failed[] }>(id, '/copy', 'POST', { commit, name }),
  delete: (id: string, commits: string[]) => call<{ commits: string[] }>(id, '/delete', 'POST', { commits }),
  recover: (id: string, commits: string[]) => call<{ commits: string[] }>(id, '/recover', 'POST', { commits }),
  empty: (id: string) => call<{ versions: number; bytes: number }>(id, '/empty', 'POST', {}),
  /** Where the film is shared; `look`: how it stands there now, not when it was last looked at. */
  sharing: (id: string, look = false) => call<{ sharing: Sharing | null }>(id, `/sharing${look ? '?look=1' : ''}`),
  /** The address a film of this name would be shared at, and about how much is copied to the shared disk. */
  shareAddress: (id: string, name: string) => call<{ url: string; bytes: number }>(id, `/sharing?suggest=${encodeURIComponent(name)}`),
  /** `url` null: shared no more; `footage`: the folder on a shared disk its media goes through (alone: it is there now; `anyway`: also one with none of it). */
  share: (id: string, how: { url: string; footage: string } | { url: null } | { footage: string; anyway?: boolean }) => call<{ sharing: Sharing | null }>(id, '/sharing', 'POST', how),
  sync: (id: string, how: SyncHow) => call<Synced>(id, '/sync', 'POST', how),
  people: (id: string) => call<People>(id, '/people'),
  /** Who a name on GitHub is, before they are let in. */
  findPerson: (id: string, name: string) => call<{ found: { login: string; name: string } }>(id, `/people?find=${encodeURIComponent(name)}`),
  changePeople: (id: string, change: { add: string } | { remove: string }) => call<People>(id, '/people', 'POST', change),
  undoSync: (id: string) => call<Restored>(id, '/sync/undo', 'POST', {}),
};

/** The codes a refusal comes with, each with its own sentence; what a sentence is about (`{file}`) is in the answer. */
const ERRORS: Record<string, string> = {
  nothing: 'errorNothing',
  lost: 'errorLost',
  'not-in-version': 'errorNotInVersion',
  current: 'errorDeleteCurrent',
  deleted: 'errorDeleted',
  none: 'errorGone',
  room: 'errorRoom',
  busy: 'errorBusy',
  'read-only': 'errorReadOnly',
  damaged: 'errorDamaged',
  waiting: 'errorWaiting',
  changed: 'errorChanged',
  newer: 'errorNewer',
  format: 'errorFormat',
  /* a shared film (history-sync.mjs) */
  offline: 'errorOffline',
  'signed-out': 'errorSignedOut',
  access: 'errorAccess',
  /* of a film that is shared here already (use-project-history) */
  'access-lost': 'errorAccessLost',
  person: 'errorPerson',
  address: 'errorAddress',
  public: 'errorPublic',
  gone: 'errorApart',
  rewritten: 'errorApart',
  unrelated: 'errorApart',
  older: 'errorOlder',
  'files-gone': 'errorFilesGone',
  linked: 'errorLinked',
  'missing-media': 'errorMissingMedia',
  'damaged-media': 'errorDamagedMedia',
  'unkept-media': 'errorUnkeptMedia',
  footage: 'errorFootage',
  'footage-away': 'errorFootageAway',
  'footage-full': 'errorFootageFull',
  'footage-apart': 'errorFootageApart',
  unwritten: 'errorUnwritten',
  git: 'errorGit',
  since: 'errorSince',
  rule: 'errorRule',
};

/** Whether a refusal with this code has a sentence of ours. */
export const historyKnows = (code: string | null | undefined) => !!code && code in ERRORS;

/** An action refused: why (a code), and what else the server said of it. */
export type Refused = { status: number; code: string | null; body?: Record<string, unknown> };

/** Which sentence a refusal gets: always our own words, never the server's text. */
export function historyErrorKey(result: Refused): string {
  const own = result.code ? ERRORS[result.code] : undefined;
  if (own === 'errorChanged' && !text(result.body?.path)) return 'versions.errorGeneric';
  if (own === 'errorRoom' && !num(result.body?.needs)) return 'versions.errorRoomShort';
  if (own) return `versions.${own}`;
  if (result.status === 404 || result.status === 501 || result.status === 503) return 'versions.errorUnavailable';
  return 'versions.errorGeneric';
}

/** That sentence with what it is about filled in: the sizes (`size`: bytes as people read them), the file. */
export function historyErrorText(t: (key: string) => string, result: Refused, size: (bytes: number) => string): string {
  return t(historyErrorKey(result))
    .replace('{needs}', size(num(result.body?.needs)))
    .replace('{free}', size(num(result.body?.free)))
    .replace('{file}', () => text(result.body?.path))
    .replace('{files}', () => { const list = paths(result.body?.files); return fileNames('en', list, '+{n}'); });
}

/** The reasons that stay until someone does something about them: each says what. */
const LASTING = new Set(['read-only', 'damaged', 'waiting', 'newer', 'format']);

/** Why the history cannot be shown: a reason of its own when it has one. */
function loadErrorKey(result: Refused): string {
  return result.code && (LASTING.has(result.code) || result.code === 'room' || result.code === 'busy') ? historyErrorKey(result) : 'versions.loadFailed';
}

/** That no version is saved on its own at the moment, and why (HistoryState `autoFailed`), said. */
export function autoFailedText(t: (key: string) => string, language: string, code: string): string {
  const why = LASTING.has(code) ? [`versions.${ERRORS[code]}`] : code === 'room' ? ['versions.errorRoomShort', 'versions.autoSaveRetry'] : ['versions.autoSaveRetry'];
  return t('versions.autoSaveFailing').replace('{why}', () => sentences(language, why.map(t)));
}

/** A progress event's numbers, checked: null when it is not one. */
export function historyProgressOf(raw: unknown): HistoryProgress | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || r.type !== 'history-progress') return null;
  const phase = r.phase === 'scan' || r.phase === 'store' || r.phase === 'write' || r.phase === 'migrate' || r.phase === 'get' || r.phase === 'send' ? r.phase : null;
  if (!phase) return null;
  return { op: text(r.op), phase, done: num(r.done), total: num(r.total) };
}

/** Whether a project event says the folder's files changed with the history (a checkout, a discard). */
export const historyMoved = (event: { type: string; moved?: unknown }) => event.type === 'history' && event.moved === true;
