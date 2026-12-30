/**
 * A film several people work on, in the version history window (studio/server/history-sync.mjs): where it is shared and
 * with whom, how many versions are to come and to go, Sync, and what is asked before two people's work is brought together.
 */
import React from 'react';
import { ArrowDownUp, Loader2, LogIn, Undo2, Users } from 'lucide-react';
import { useLanguage, useT } from '@/i18n';
import { backText, counted, historyApi, historyErrorText, listed, newsText, sentences, type Conflict, type Refused, type SyncHow } from '@/lib/project-history';
import { formatBytes } from '@/lib/project-sources';
import { usePart } from '@/studio/parts';
import { FootageFolder, pickFootageFolder } from './FootageFolder';
import { GitHubSignIn, GitNeeded } from './GitHubSignIn';
import { SharedPeople } from './ProjectHistoryPeople';
import { Ask } from './ProjectHistoryParts';
import type { ProjectHistory } from './use-project-history';

type Question = { kind: 'share'; url: string; bytes: number; footage: string; trouble?: string } | { kind: 'sign-in' | 'git'; then: () => void } | { kind: 'people' } | { kind: 'stop' }
  /* a folder with none of the film's footage */
  | { kind: 'folder'; folder: string; then: () => void }
  /* `how`: what was answered to earlier questions of the same sync */
  | { kind: 'choose'; conflicts: Conflict[]; mine: string; theirs: string; how: SyncHow } | { kind: 'back'; back: string; parts: string[] };
type Notice = { text: string; action?: { label: string; run: () => void }; failed?: boolean };
/** Troubles with the shared folder: choosing it is offered with them. */
const OF_THE_FOLDER = new Set(['footage', 'footage-away', 'footage-apart', 'missing-media']);

/**
 * `box`: what stands under the list of versions; `question`: what is asked over the window, one at a time (null: nothing).
 * `unfinished`: the last sync did not end, and what can be done about it. `say`: what came of it, at the foot of the window.
 * `show`: a version of the list, opened there.
 */
export function useSharing({ projectId, projectName, history, unsaved, say, show }: {
  projectId: string; projectName: string; history: ProjectHistory; unsaved: boolean; say: (notice: Notice | null) => void; show: (commit: string) => void;
}) {
  const t = useT();
  const language = useLanguage();
  /* a version shown as it plays (studio/parts `history.preview`): both are watched before one is chosen */
  const VersionPreview = usePart('history.preview');
  const [asking, setAsking] = React.useState<Question | null>(null);
  const [kept, setKept] = React.useState<Record<string, 'mine' | 'theirs'>>({});
  /* the one both changed whose two versions are shown: one at a time, each pair is two players */
  const [watching, setWatching] = React.useState<string | null>(null);
  /* GitHub is asked who the person is, before the first question */
  const [beginning, setBeginning] = React.useState(false);
  const { sharing, sharingTrouble, busy } = history;
  const parts = history.state?.scope?.parts ?? 1;
  const count = (key: string, n: number) => counted(t(key), n);
  const nameOf = (part: string) => part || t('versions.mainTimeline');
  const wrong = (result: Refused) => historyErrorText(t, result, formatBytes);
  /** Signed in first, then on with what was being done. */
  const signIn = (then: () => void) => setAsking({ kind: 'sign-in', then });

  const undo = async () => {
    say(null);
    const result = await history.undoSync();
    say(result.ok ? { text: t('versions.syncUndone') } : refused(result));
  };
  /** The shared folder, chosen in the system's own dialog; then on with the sync that could not find it. */
  const relink = async () => {
    const folder = await pickFootageFolder(t, sharing?.footage).catch(() => null);
    if (folder) await moveTo(folder, () => void sync());
  };
  const moveTo = async (footage: string, then: () => void, anyway = false) => {
    const result = await history.share({ footage, anyway });
    if (result.ok) then();
    else if (result.code === 'footage-other') setAsking({ kind: 'folder', folder: footage, then });
    else say(refused(result));
    return result;
  };
  /** Files the film uses, gone from its folder: there again as the version `from` has them. */
  const putBack = async (from: string, files: string[]) => {
    if ((await history.files(from, files)).ok) await sync();
  };
  /** Why a sync was refused, with what can be done about it there. It stays until something else is done: the disk may have to be fetched first. */
  const refused = (result: Refused): Notice => {
    const { from, files } = (result.body ?? {}) as { from?: string; files?: string[] };
    return { text: wrong(result), failed: true, action: OF_THE_FOLDER.has(result.code ?? '') ? { label: t('versions.footagePick'), run: () => void relink() }
      : result.code === 'files-gone' && from && files ? { label: t('versions.putBack'), run: () => void putBack(from, files) }
        : result.code === 'since' && from ? { label: t('versions.sinceShow'), run: () => show(from) } : undefined };
  };
  const { unfinished } = history;
  const waits: Notice | null = unfinished === 'asks' ? { text: t('versions.syncAsks'), action: { label: t('versions.syncAnswer'), run: () => void sync() } }
    /* signing in, and git, are asked for at once: said again later, it may long be done */
    : unfinished && !['signed-out', 'git'].includes(unfinished.code ?? '') ? refused(unfinished) : null;

  const sync = async (how: SyncHow = {}, action?: Notice['action']) => {
    setAsking(null);
    say(null);
    const result = await history.sync(how);
    if (!result.ok) {
      if (result.code === 'signed-out') signIn(() => void sync(how, action));
      else if (result.code === 'git') setAsking({ kind: 'git', then: () => void sync(how, action) });
      else say(refused(result));
      return;
    }
    const { body } = result;
    if ('conflicts' in body) {
      setKept({});
      setWatching(body.conflicts.find((c) => c.folder !== undefined)?.key ?? null);
      setAsking({ kind: 'choose', ...body, how });
      return;
    }
    if ('back' in body) { setAsking({ kind: 'back', back: body.back, parts: body.parts }); return; }
    say({
      text: sentences(language, [
        /* shared just now */
        action && t('versions.shareDone'),
        body.got > 0 && count('versions.syncGot', body.got), body.sent > 0 && count('versions.syncSent', body.sent), !body.got && !body.sent && t('versions.syncSame'),
        ...(body.takenBack ?? []).map((b) => backText(t, language, 'versions.gotBack', b)),
        ...(body.renamed ?? []).map((r) => t(r.replaced ? 'versions.renamedOld' : 'versions.renamedNew').replace('{from}', () => nameOf(r.from)).replace('{to}', () => nameOf(r.to))),
      ]),
      action,
    });
  };
  const begin = async () => {
    say(null);
    setBeginning(true);
    const result = await historyApi.shareAddress(projectId, projectName);
    setBeginning(false);
    if (result.ok) setAsking({ kind: 'share', footage: '', ...result.body });
    else if (result.code === 'signed-out') signIn(() => void begin());
    else if (result.code === 'git') setAsking({ kind: 'git', then: () => void begin() });
    else say({ text: wrong(result), failed: true });
  };
  /* the question was closed while the film was being shared: it is not, then, and nothing of it is sent */
  const given = React.useRef(false);
  const share = async (asked: Extract<Question, { kind: 'share' }>) => {
    given.current = false;
    setAsking({ ...asked, trouble: undefined });
    const result = await history.share({ url: asked.url.trim(), footage: asked.footage });
    if (given.current) {
      const back = result.ok ? await history.share({ url: null }) : null;
      say(back && !back.ok ? { text: wrong(back), failed: true } : { text: t('versions.shareCancelled') });
    } else if (result.ok) await sync({}, { label: t('versions.inviteSomeone'), run: () => setAsking({ kind: 'people' }) });
    else if (result.code === 'signed-out') signIn(() => setAsking(asked));
    else setAsking({ ...asked, trouble: wrong(result) });
  };
  const stop = async () => {
    setAsking(null);
    const result = await history.share({ url: null });
    say(result.ok ? { text: t('versions.shareStopped') } : { text: wrong(result), failed: true });
  };

  const send = (sharing?.send ?? 0) + (unsaved ? 1 : 0);
  const signedOut = sharingTrouble?.code === 'signed-out';
  /* an older version is shown, with nothing changed in it: there is nothing to sync until the newest is, or something is changed */
  const older = unsaved ? undefined : sharing?.older;
  const syncing = busy === 'sync';
  const box = sharing === undefined ? null : sharing ? (
    <div className="mb-2">
      <div className="mb-2 flex items-start gap-1 pl-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <span className={`min-w-0 flex-1 py-0.5 ${sharingTrouble ? 'text-[var(--err)]' : ''}`}>
          {sharingTrouble ? wrong(sharingTrouble)
            : listed(language, [older && t('versions.olderShown'), newsText(t, language, sharing, parts > 1), send > 0 && count('versions.toSend', send)].filter((x): x is string => !!x)) || t('versions.syncSame')}
        </span>
        <button type="button" disabled={!!busy} onClick={() => setAsking({ kind: 'people' })}
          className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40">
          <Users size={12} />{t('versions.people')}
        </button>
      </div>
      <button type="button" disabled={!!busy} onClick={() => (signedOut ? signIn(() => void history.lookSharing()) : older ? void history.checkout(older) : void sync())}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-2 py-2 text-[12px] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] disabled:opacity-40">
        {syncing ? <Loader2 size={13} className="animate-spin" /> : signedOut ? <LogIn size={13} /> : <ArrowDownUp size={13} />}
        {t(syncing ? 'versions.syncing' : signedOut ? 'versions.signIn' : older ? 'versions.syncNewest' : unsaved ? 'versions.saveSync' : 'versions.sync')}
      </button>
      {sharing.undo ? (
        <button type="button" disabled={!!busy} onClick={() => void undo()}
          className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40">
          <Undo2 size={13} />{t('versions.syncUndo')}
        </button>
      ) : null}
    </div>
  ) : (
    <button type="button" disabled={!!busy || beginning} onClick={() => void begin()}
      className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40">
      {beginning ? <Loader2 size={13} className="animate-spin" /> : <Users size={13} />}{t('versions.share')}
    </button>
  );

  const leave = () => { given.current = true; setAsking(null); if (waits) say(waits); };
  const cancel = { label: t('versions.cancel'), weight: 'quiet' as const, onClick: leave };
  let question: React.ReactNode = null;
  if (asking?.kind === 'share') {
    question = (
      <Ask key="share" title={t('versions.shareTitle')} body={t('versions.shareBody')} onCancel={leave}
        input={{ value: asking.url, onChange: (url) => setAsking({ ...asking, url, trouble: undefined }), placeholder: t('versions.shareAddress'), label: t('versions.shareAddressLabel') }}
        trouble={asking.trouble}
        actions={[cancel, { label: t('versions.shareConfirm'), weight: 'primary', working: busy === 'share', disabled: !!busy || !asking.url.trim() || !asking.footage, onClick: () => void share(asking) }]}>
        <p className="mt-3.5 text-[11.5px] text-[var(--text-muted)]">{t('versions.shareFolderLabel')}</p>
        <FootageFolder value={asking.footage} disabled={!!busy} onChange={(footage) => setAsking({ ...asking, footage, trouble: undefined })} />
        <p className="mt-2 text-[12px] leading-relaxed text-[var(--text)]">{t('versions.shareSize').replace('{size}', formatBytes(asking.bytes))}</p>
        <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--text-muted)]">{sentences(language, [t('versions.shareAll'), parts > 1 && t('versions.shareOneHistory')])}</p>
      </Ask>
    );
  } else if (asking?.kind === 'sign-in') {
    question = <GitHubSignIn onCancel={leave} onDone={() => { setAsking(null); asking.then(); }} />;
  } else if (asking?.kind === 'git') {
    question = <GitNeeded onCancel={leave} onAgain={() => { setAsking(null); asking.then(); }} />;
  } else if (asking?.kind === 'people' && sharing) {
    question = (
      <SharedPeople projectId={projectId} url={sharing.url} footage={sharing.footage ?? ''} busy={!!busy} onFootage={(footage) => moveTo(footage, () => setAsking({ kind: 'people' }))} onClose={leave} onSignIn={() => signIn(() => setAsking({ kind: 'people' }))}
        onStop={() => setAsking({ kind: 'stop' })} />
    );
  } else if (asking?.kind === 'stop') {
    question = (
      <Ask key="stop" title={t('versions.shareStopTitle')} body={t('versions.shareStopBody')} careful onCancel={leave}
        actions={[cancel, { label: t('versions.shareStop'), weight: 'danger', disabled: !!busy, onClick: () => void stop() }]} />
    );
  } else if (asking?.kind === 'folder') {
    const { folder, then } = asking;
    question = (
      <Ask key="folder" title={t('versions.folderTitle').replace('{folder}', () => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder)} body={t('versions.folderBody')} careful onCancel={leave}
        actions={[cancel, { label: t('versions.folderAnyway'), weight: 'secondary', disabled: !!busy, onClick: () => { setAsking(null); void moveTo(folder, then, true); } },
          { label: t('versions.folderOther'), weight: 'primary', disabled: !!busy, onClick: () => void pickFootageFolder(t, sharing?.footage).catch(() => null).then((next) => { if (next) { setAsking(null); void moveTo(next, then); } }) }]} />
    );
  } else if (asking?.kind === 'back') {
    question = (
      <Ask key="back" title={t('versions.backTitle')} body={t('versions.backBody').replace('{names}', () => listed(language, asking.parts.map(nameOf)))} careful onCancel={leave}
        actions={[cancel, { label: t('versions.backConfirm'), weight: 'danger', disabled: !!busy, onClick: () => void sync({ back: asking.back }) },
          { label: t('versions.backForward'), weight: 'primary', disabled: !!busy, onClick: () => void sync({ forward: asking.back }) }]} />
    );
  } else if (asking?.kind === 'choose') {
    const { conflicts, how } = asking, left = conflicts.filter((c) => !kept[c.key]).length;
    const choices = conflicts.flatMap((c) => (kept[c.key] ? c.files.map((f) => ({ ...f, keep: kept[c.key] })) : []));
    question = (
      <Ask key="choose" title={t('versions.chooseTitle')} body={t('versions.chooseBody')} careful wide={!!VersionPreview && conflicts.some((c) => c.folder !== undefined)} onCancel={leave}
        actions={[cancel, { label: t('versions.sync'), weight: 'primary', disabled: !!busy || left > 0, onClick: () => void sync({ ...how, choices: [...how.choices ?? [], ...choices] }) }]}>
        <div className="mt-3 max-h-[62vh] space-y-2 overflow-y-auto p-px">
          {conflicts.map((c) => {
            const by = c.by || t('versions.someone');
            const shown = !!VersionPreview && c.folder !== undefined && watching === c.key;
            return (
              <fieldset key={c.key} className="min-w-0 rounded-lg bg-[var(--bg-field)] px-3 py-2.5">
                <legend className="sr-only">{nameOf(c.name)}</legend>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-[12.5px] font-medium text-[var(--text)]">{nameOf(c.name)}</p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{t(c.gone === 'mine' ? 'versions.chooseGoneMine' : c.gone === 'theirs' ? 'versions.chooseGoneTheirs' : 'versions.chooseBoth').replace('{name}', () => by)}</p>
                  </div>
                  {VersionPreview && c.folder !== undefined && !shown ? (
                    <button type="button" onClick={() => setWatching(c.key)} className="shrink-0 rounded-md px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">{t('versions.watchBoth')}</button>
                  ) : null}
                </div>
                <div className={shown ? 'mt-2.5 grid grid-cols-2 gap-3' : 'mt-2 flex flex-wrap gap-x-5 gap-y-1.5'}>
                  {(['mine', 'theirs'] as const).map((side) => {
                    const on = kept[c.key] === side;
                    return (
                      <div key={side} data-side={side} className="min-w-0">
                        {shown && VersionPreview ? (
                          <div className={`mb-2 flex h-[min(300px,34vh)] flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-app)] ${on ? 'ring-2 ring-[var(--accent)]' : ''}`}>
                            {c.gone === side
                              ? <p className="m-auto text-[12px] text-[var(--text-muted)]">{t('versions.fileDeleted')}</p>
                              : <VersionPreview projectId={projectId} commit={asking[side]} part={side === 'mine' ? c.mineFolder : c.folder} />}
                          </div>
                        ) : null}
                        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--text)]">
                          <input type="radio" name={`keep ${c.key}`} checked={on} onChange={() => setKept((k) => ({ ...k, [c.key]: side }))} className="accent-[var(--text)]" />
                          {c.gone === side ? t('versions.keepDeleted') : side === 'mine' ? t('versions.keepMine') : t('versions.keepTheirs').replace('{name}', () => by)}
                        </label>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
        {conflicts.length > 1 && left ? <p className="mt-2 text-right text-[11.5px] text-[var(--text-muted)]">{count('versions.chooseLeft', left)}</p> : null}
      </Ask>
    );
  }
  return { box, question, waits };
}
