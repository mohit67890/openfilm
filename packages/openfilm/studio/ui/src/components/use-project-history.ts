/**
 * A project's version history and the actions on it, for the Version history panel.
 *
 *   const history = useProjectHistory(projectId, { onError: toast.showError, beforeChange: settleWorkbenches });
 *   // on the project's `{ type: 'history' }` event: history.refresh()
 *   <ProjectHistoryControls history={history} open={open} onClose={…} />
 *
 * It loads on mount (and when the project changes), after each of its own actions, and when `refresh()` is called.
 * A failed action is said through `onError`, but those the panel asks about itself: what the project holds cannot be kept
 * before going back, the disk being full (cannotKeep), and a lost file that is there again ('dirty'); and those of sharing
 * and syncing, which it says where they were asked for.
 * A checkout or a discard tells every page of the project (`{ type: 'history', moved }`), whose workbenches read the
 * film and Studio's state of it again (shell/history tells each: its `restored`).
 */
import React from 'react';
import { projectEvents } from '@/api';
import { useT } from '@/i18n';
import {
  historyApi, historyErrorText, historyProgressOf, type HistoryProgress, type HistoryResult, type HistoryState, type Refused, type Restored,
  type Sharing, type SyncHow, type Synced,
} from '@/lib/project-history';
import { formatBytes } from '@/lib/project-sources';

/** How many versions the list asks for at a time. */
const PAGE = 50;

/** The shared film is looked at again this often while the page is shown, and no sooner than this after the last time. */
const LOOK_EVERY_MS = 3 * 60_000, LOOK_AGAIN_MS = 60_000;

/** Refused by GitHub, of a film that could be opened before: the person was taken off it, or it is gone. */
const letOut = <T,>(result: HistoryResult<T>): HistoryResult<T> => (!result.ok && result.code === 'access' ? { ...result, code: 'access-lost' } : result);

/** Whether going back was refused because what the project holds could not be kept first: going on without is the person's to say. */
export const cannotKeep = (result: Refused) => result.code === 'room' && result.body?.keeping === true;

export interface ProjectHistory {
  /** null: not loaded yet. */
  state: HistoryState | null;
  /** Why the history could not be read the last time (a string key): the panel says so and offers to try again. */
  error: string | null;
  /** An action on its way: the panel waits. */
  busy: string | null;
  /** How far the action on its way is (or the history being loaded, when an older one is brought up to date). */
  progress: HistoryProgress | null;
  refresh: () => Promise<void>;
  /** Older versions too, PAGE more. */
  showMore: () => Promise<void>;
  /** `unkept`: big files the project's disk can keep no second name of: the version has them while the project does */
  save: (message: string) => Promise<HistoryResult<{ commit: string; unkept?: string[] }>>;
  /** A version's name, given or changed; '': none. */
  name: (commit: string, name: string) => Promise<boolean>;
  /** Back to the version checked out, what is there kept as a version first; `anyway`: also when it cannot be. */
  discard: (anyway?: boolean) => Promise<HistoryResult<Restored>>;
  /** Back to a version, the same way. */
  checkout: (commit: string, anyway?: boolean) => Promise<HistoryResult<Restored & { commit: string }>>;
  /** Some files alone, as a version has them (historyApi.files). */
  files: (commit: string, paths: string[], exact?: boolean) => Promise<HistoryResult<Restored & { commit: string }>>;
  /** film.html missing: only it put back from `commit`, every other file left as it is */
  restoreLost: (commit: string) => Promise<HistoryResult<{ commit: string }>>;
  copy: (commit: string, name: string) => Promise<HistoryResult<{ project: { id: string; name: string } } & Pick<Restored, 'missing' | 'failed'>>>;
  delete: (commits: string[]) => Promise<boolean>;
  recover: (commits: string[]) => Promise<boolean>;
  /** The deleted ones gone for good: how many, and the room that gives back. */
  empty: () => Promise<HistoryResult<{ versions: number; bytes: number }>>;
  /** Where the film is shared; null: it is not; undefined: not known yet. */
  sharing: Sharing | null | undefined;
  /** Why the shared film could not be looked at the last time. */
  sharingTrouble: Refused | null;
  /** The last sync that did not end: why it was refused, or 'asks', a question of its that waits; null: none. */
  unfinished: Refused | 'asks' | null;
  /** How it stands there now. */
  lookSharing: () => Promise<void>;
  share: (how: Parameters<typeof historyApi.share>[1]) => Promise<HistoryResult<{ sharing: Sharing | null }>>;
  sync: (how: SyncHow) => Promise<HistoryResult<Synced>>;
  undoSync: () => Promise<HistoryResult<Restored>>;
}

export function useProjectHistory(projectId: string, {
  onError,
  beforeChange,
}: {
  /** A failed action, in a sentence for the person (show it as an error toast). */
  onError: (message: string) => void;
  /** Runs before committing, discarding or checking out: edits still waiting to be written land first, so the
   * version holds what the person sees and a checkout is not undone by them. */
  beforeChange?: () => Promise<unknown>;
}): ProjectHistory {
  const t = useT();
  const [state, setState] = React.useState<HistoryState | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [progress, setProgress] = React.useState<HistoryProgress | null>(null);
  const [sharing, setSharing] = React.useState<Sharing | null | undefined>(undefined);
  const [sharingTrouble, setSharingTrouble] = React.useState<Refused | null>(null);
  const [unfinished, setUnfinished] = React.useState<Refused | 'asks' | null>(null);
  /* a ref as well as state: a second click lands before React re-renders */
  const inFlight = React.useRef(false);
  const limit = React.useRef(PAGE);
  /* the newest reading asked for: an older one that answers later is not shown over it, nor one of another project */
  const asked = React.useRef(0);
  const shownProject = React.useRef(projectId);
  shownProject.current = projectId;

  const refresh = React.useCallback(async () => {
    const ask = ++asked.current;
    const [fresh, shared] = await Promise.all([historyApi.load(projectId, limit.current), historyApi.sharing(projectId)]);
    if (ask !== asked.current) return;
    if (shared.ok) setSharing(shared.body.sharing);
    /* not loaded: keep what is shown; one hiccup should not empty the panel */
    if (fresh.state) setState(fresh.state);
    setError(fresh.error);
    /* loading may have brought an older history up to date, with progress of its own */
    if (!inFlight.current) setProgress(null);
  }, [projectId]);

  const lookSharing = React.useCallback(async () => {
    const before = asked.current;
    const result = letOut(await historyApi.sharing(projectId, true));
    if (shownProject.current !== projectId) return;
    setSharingTrouble(result.ok ? null : result);
    if (!result.ok) return;
    /* GitHub may take long: what was done here meanwhile is not in its answer, so that is read again */
    if (before === asked.current) setSharing(result.body.sharing);
    else await refresh();
  }, [projectId, refresh]);

  React.useEffect(() => {
    setState(null);
    setError(null);
    setSharing(undefined);
    setSharingTrouble(null);
    setUnfinished(null);
    limit.current = PAGE;
    void refresh();
  }, [refresh]);

  /* the others' versions are looked for while the film is open, so the person hears of them with this window closed */
  const isShared = !!sharing;
  React.useEffect(() => {
    if (!isShared) return;
    let last = 0;
    const look = () => {
      if (document.hidden || inFlight.current || Date.now() - last < LOOK_AGAIN_MS) return;
      last = Date.now();
      void lookSharing();
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
  }, [isShared, lookSharing]);

  /* how far an action is, as the server says while it runs; the history event at its end clears it */
  React.useEffect(() => {
    setProgress(null);
    return projectEvents(projectId, (event) => {
      if (event.type === 'history') { setProgress(null); return; }
      const p = historyProgressOf(event);
      if (p) setProgress(p);
    });
  }, [projectId]);

  /** Run one action at a time; a refusal is said, but those the panel answers itself (`quiet`). */
  const act = React.useCallback(async <T,>(name: string, run: () => Promise<HistoryResult<T>>, quiet?: (result: Refused) => boolean): Promise<HistoryResult<T>> => {
    if (inFlight.current) return { ok: false, status: 429, code: 'busy' };
    inFlight.current = true;
    setBusy(name);
    try {
      const result = await run();
      if (!result.ok && !quiet?.(result)) onError(historyErrorText(t, result, formatBytes));
      await refresh();
      return result;
    } finally {
      inFlight.current = false;
      setBusy(null);
      setProgress(null);
    }
  }, [onError, refresh, t]);
  /** The same for what reads or changes the folder: the edits still waiting to be written land first. */
  const change = <T,>(name: string, run: () => Promise<HistoryResult<T>>, quiet?: (result: Refused) => boolean) =>
    act(name, async () => { await beforeChange?.(); return run(); }, quiet);

  return {
    state,
    error,
    busy,
    progress,
    refresh,
    showMore: async () => { limit.current += PAGE; await refresh(); },
    save: (message) => change('save', () => historyApi.save(projectId, message)),
    name: async (commit, name) => (await act('name', () => historyApi.name(projectId, commit, name))).ok,
    discard: (anyway = false) => change('discard', () => historyApi.discard(projectId, anyway), cannotKeep),
    checkout: (commit, anyway = false) => change('checkout', () => historyApi.checkout(projectId, commit, anyway), cannotKeep),
    files: (commit, paths, exact = false) => change('files', () => historyApi.files(projectId, commit, paths, exact)),
    restoreLost: (commit) => change('checkout', () => historyApi.restoreLost(projectId, commit), (r) => r.code === 'dirty'),
    copy: (commit, name) => act('copy', () => historyApi.copy(projectId, commit, name)),
    delete: async (commits) => (await act('delete', () => historyApi.delete(projectId, commits))).ok,
    recover: async (commits) => (await act('recover', () => historyApi.recover(projectId, commits))).ok,
    empty: () => act('empty', () => historyApi.empty(projectId)),
    sharing,
    sharingTrouble,
    unfinished,
    lookSharing,
    share: (how) => act('share', async () => { const r = await historyApi.share(projectId, how); if (r.ok) { setSharingTrouble(null); setUnfinished(null); } return r; }, () => true),
    sync: (how) => change('sync', async () => {
      setUnfinished(null);
      const r = letOut(await historyApi.sync(projectId, how));
      if (r.ok) setSharingTrouble(null);
      /* signing in, and git, are asked for at once: said again later, it may long be done */
      setUnfinished(!r.ok ? (r.code === 'signed-out' || r.code === 'git' ? null : r) : 'sent' in r.body ? null : 'asks');
      return r;
    }, () => true),
    undoSync: () => change('undo-sync', () => historyApi.undoSync(projectId), () => true),
  };
}
