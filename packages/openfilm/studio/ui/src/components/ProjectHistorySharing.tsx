/**
 * A film several people work on, in the version history window (studio/server/history-sync.mjs): where it is shared and
 * with whom, how many versions are to come and to go, Sync, and what is asked before two people's work is brought together.
 */
import React from 'react';
import { ArrowDownUp, Loader2, LogIn, Undo2, Users } from 'lucide-react';
import { useLanguage, useT } from '@/i18n';
import { counted, historyApi, historyErrorText, listed, newsText, sentences, type Conflict, type SyncChoice } from '@/lib/project-history';
import { formatBytes } from '@/lib/project-sources';
import { usePart } from '@/studio/parts';
import { FootageFolder } from './FootageFolder';
import { GitHubSignIn } from './GitHubSignIn';
import { SharedPeople } from './ProjectHistoryPeople';
import { Ask } from './ProjectHistoryParts';
import type { ProjectHistory } from './use-project-history';

type Question = { kind: 'share'; url: string; bytes: number; footage: string } | { kind: 'sign-in'; then: () => void } | { kind: 'people' }
  | { kind: 'choose'; conflicts: Conflict[]; mine: string; theirs: string; back?: string } | { kind: 'back'; back: string; parts: string[] };
type Action = { label: string; run: () => void };
type Said = (notice: { text: string; action?: Action; failed?: boolean } | null) => void;
/** Troubles with the shared folder: where it is chosen is offered with them. */
const OF_THE_FOLDER = new Set(['footage', 'footage-away', 'footage-apart', 'missing-media']);

/**
 * `box`: what stands under the list of versions; `question`: what is asked over the window, one at a time (null: nothing).
 * `say`: what came of it, at the foot of the window.
 */
export function useSharing({ projectId, projectName, history, unsaved, say, onError }: {
  projectId: string; projectName: string; history: ProjectHistory; unsaved: boolean; say: Said; onError: (message: string) => void;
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
  const count = (key: string, n: number) => counted(t(key), n);
  const nameOf = (part: string) => part || t('versions.mainTimeline');
  /** Signed in first, then on with what was being done. */
  const signIn = (then: () => void) => setAsking({ kind: 'sign-in', then });

  const undo = async () => {
    say(null);
    const result = await history.undoSync();
    if (result.ok) say({ text: t('versions.syncUndone') });
  };
  const sync = async (how: { choices?: SyncChoice[]; back?: string } = {}, action?: Action) => {
    setAsking(null);
    say(null);
    const result = await history.sync(how);
    if (!result.ok) {
      if (result.code === 'signed-out') signIn(() => void sync(how, action));
      /* it stays in the window until something else is done: the disk may have to be fetched first */
      else say({ text: historyErrorText(t, result, formatBytes), failed: true, ...(OF_THE_FOLDER.has(result.code ?? '') ? { action: { label: t('versions.footagePick'), run: () => setAsking({ kind: 'people' }) } } : {}) });
      return;
    }
    const { body } = result;
    if ('conflicts' in body) {
      setKept({});
      setWatching(body.conflicts.find((c) => c.folder !== undefined)?.key ?? null);
      setAsking({ kind: 'choose', ...body, back: how.back });
      return;
    }
    if ('back' in body) { setAsking({ kind: 'back', back: body.back, parts: body.parts }); return; }
    say({
      text: sentences(language, [body.got > 0 && count('versions.syncGot', body.got), body.sent > 0 && count('versions.syncSent', body.sent), !body.got && !body.sent && t('versions.syncSame')]),
      action,
    });
  };
  const begin = async () => {
    setBeginning(true);
    const result = await historyApi.shareAddress(projectId, projectName);
    setBeginning(false);
    if (result.ok) setAsking({ kind: 'share', footage: '', ...result.body });
    else if (result.code === 'signed-out') signIn(() => void begin());
    else onError(historyErrorText(t, result, formatBytes));
  };
  const share = async (url: string, footage: string) => {
    if ((await history.share({ url, footage })).ok) await sync({}, { label: t('versions.inviteSomeone'), run: () => setAsking({ kind: 'people' }) });
  };

  const send = (sharing?.send ?? 0) + (unsaved ? 1 : 0);
  const signedOut = sharingTrouble?.code === 'signed-out';
  const box = sharing === undefined ? null : sharing ? (
    <div className="mb-2">
      <div className="mb-2 flex items-start gap-1 pl-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <span className={`min-w-0 flex-1 py-0.5 ${sharingTrouble ? 'text-[var(--err)]' : ''}`}>
          {sharingTrouble ? historyErrorText(t, sharingTrouble, formatBytes)
            : listed(language, [newsText(t, language, sharing), send > 0 && count('versions.toSend', send)].filter((x): x is string => !!x)) || t('versions.syncSame')}
        </span>
        <button type="button" disabled={!!busy} onClick={() => setAsking({ kind: 'people' })}
          className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40">
          <Users size={12} />{t('versions.people')}
        </button>
      </div>
      <button type="button" disabled={!!busy} onClick={() => (signedOut ? signIn(() => void history.lookSharing()) : void sync())}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-2 py-2 text-[12px] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] disabled:opacity-40">
        {signedOut ? <LogIn size={13} /> : <ArrowDownUp size={13} />}{t(signedOut ? 'versions.signIn' : unsaved ? 'versions.saveSync' : 'versions.sync')}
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

  const leave = () => setAsking(null);
  const cancel = { label: t('versions.cancel'), weight: 'quiet' as const, onClick: leave };
  let question: React.ReactNode = null;
  if (asking?.kind === 'share') {
    question = (
      <Ask key="share" title={t('versions.shareTitle')} body={t('versions.shareBody')} onCancel={leave}
        input={{ value: asking.url, onChange: (url) => setAsking({ ...asking, url }), placeholder: t('versions.shareAddress') }}
        actions={[cancel, { label: t('versions.shareConfirm'), weight: 'primary', disabled: !!busy || !asking.url.trim() || !asking.footage, onClick: () => void share(asking.url.trim(), asking.footage) }]}>
        <p className="mt-3.5 text-[12px] leading-relaxed text-[var(--text-muted)]">{t('versions.footageBody')}</p>
        <FootageFolder value={asking.footage} disabled={!!busy} onChange={(footage) => setAsking({ ...asking, footage })} />
        <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--text)]">{t('versions.shareSize').replace('{size}', formatBytes(asking.bytes))}</p>
      </Ask>
    );
  } else if (asking?.kind === 'sign-in') {
    question = <GitHubSignIn onCancel={leave} onDone={() => { setAsking(null); asking.then(); }} />;
  } else if (asking?.kind === 'people' && sharing) {
    question = (
      <SharedPeople projectId={projectId} url={sharing.url} footage={sharing.footage ?? ''} busy={!!busy} onFootage={(footage) => void history.share({ footage })} onClose={leave} onSignIn={() => signIn(() => setAsking({ kind: 'people' }))}
        onStop={() => { setAsking(null); void history.share({ url: null }).then((r) => { if (r.ok) say({ text: t('versions.shareStopped') }); }); }} />
    );
  } else if (asking?.kind === 'back') {
    question = (
      <Ask key="back" title={t('versions.backTitle')} body={t('versions.backBody').replace('{names}', () => listed(language, asking.parts.map(nameOf)))} careful onCancel={leave}
        actions={[cancel, { label: t('versions.backConfirm'), weight: 'danger', disabled: !!busy, onClick: () => void sync({ back: asking.back }) }]} />
    );
  } else if (asking?.kind === 'choose') {
    const { conflicts, back } = asking;
    const choices = conflicts.flatMap((c) => (kept[c.key] ? c.files.map((f) => ({ ...f, keep: kept[c.key] })) : []));
    question = (
      <Ask key="choose" title={t('versions.chooseTitle')} body={t('versions.chooseBody')} careful wide={!!VersionPreview && conflicts.some((c) => c.folder !== undefined)} onCancel={leave}
        actions={[cancel, { label: t('versions.sync'), weight: 'primary', disabled: !!busy || conflicts.some((c) => !kept[c.key]), onClick: () => void sync({ choices, back }) }]}>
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
                              : <VersionPreview projectId={projectId} commit={asking[side]} part={c.folder} />}
                          </div>
                        ) : null}
                        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--text)]">
                          <input type="radio" name={`keep ${c.key}`} checked={on} onChange={() => setKept((k) => ({ ...k, [c.key]: side }))} className="accent-[var(--text)]" />
                          {side === 'mine' ? t('versions.keepMine') : t('versions.keepTheirs').replace('{name}', () => by)}
                        </label>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
      </Ask>
    );
  }
  return { box, question };
}
