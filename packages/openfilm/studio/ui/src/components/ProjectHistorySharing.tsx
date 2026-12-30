/**
 * A film several people work on, in the version history window (studio/server/history-sync.mjs): where it is shared, how
 * many versions are to come and to go, Sync, and what is asked before two people's work is brought together.
 */
import React from 'react';
import { ArrowDownUp, Users } from 'lucide-react';
import { useLanguage, useT } from '@/i18n';
import { counted, historyApi, historyErrorText, listed, sentences, type Conflict, type SyncChoice } from '@/lib/project-history';
import { formatBytes } from '@/lib/project-sources';
import { Ask } from './ProjectHistoryParts';
import type { ProjectHistory } from './use-project-history';

type Question = { kind: 'share'; url: string } | { kind: 'shared' } | { kind: 'choose'; conflicts: Conflict[]; back?: string } | { kind: 'back'; back: string; parts: string[] };
type Said = (notice: { text: string; action?: { label: string; run: () => void } } | null) => void;

/** The address as people say it. */
const plain = (url: string) => url.replace(/^https:\/\//, '');

/**
 * `box`: what stands under the list of versions; `question`: what is asked over the window, one at a time (null: nothing).
 * `say`: what came of it, at the foot of the window.
 */
export function useSharing({ projectId, projectName, history, unsaved, say, onError }: {
  projectId: string; projectName: string; history: ProjectHistory; unsaved: boolean; say: Said; onError: (message: string) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const [asking, setAsking] = React.useState<Question | null>(null);
  const [kept, setKept] = React.useState<Record<string, 'mine' | 'theirs'>>({});
  const { sharing, sharingTrouble, busy } = history;
  const count = (key: string, n: number) => counted(t(key), n);
  const nameOf = (part: string) => part || t('versions.mainTimeline');

  const undo = async () => {
    say(null);
    const result = await history.undoSync();
    if (result.ok) say({ text: t('versions.syncUndone') });
  };
  const sync = async (how: { choices?: SyncChoice[]; back?: string } = {}) => {
    setAsking(null);
    say(null);
    const result = await history.sync(how);
    if (!result.ok) return;
    const { body } = result;
    if ('conflicts' in body) { setKept({}); setAsking({ kind: 'choose', conflicts: body.conflicts, back: how.back }); return; }
    if ('back' in body) { setAsking({ kind: 'back', back: body.back, parts: body.parts }); return; }
    say({
      text: sentences(language, [body.got > 0 && count('versions.syncGot', body.got), body.sent > 0 && count('versions.syncSent', body.sent), !body.got && !body.sent && t('versions.syncSame')]),
      ...(body.before ? { action: { label: t('versions.syncUndo'), run: () => void undo() } } : {}),
    });
  };
  const begin = async () => {
    const result = await historyApi.shareAddress(projectId, projectName);
    if (result.ok) setAsking({ kind: 'share', url: result.body.url });
    else onError(historyErrorText(t, result, formatBytes));
  };
  const share = async (url: string) => { if ((await history.share(url)).ok) await sync(); };

  const send = (sharing?.send ?? 0) + (unsaved ? 1 : 0);
  const box = sharing === undefined ? null : sharing ? (
    <div className="mb-2">
      <button type="button" disabled={!!busy} onClick={() => setAsking({ kind: 'shared' })} title={plain(sharing.url)}
        className="mb-2 flex w-full items-center gap-1.5 rounded-md px-1 text-left text-[11px] leading-relaxed text-[var(--text-muted)] hover:text-[var(--text)]">
        <Users size={12} className="shrink-0" />
        <span className={`min-w-0 flex-1 ${sharingTrouble ? 'text-[var(--err)]' : ''}`}>
          {sharingTrouble ? historyErrorText(t, sharingTrouble, formatBytes)
            : listed(language, [sharing.get > 0 && count('versions.toGet', sharing.get), send > 0 && count('versions.toSend', send)].filter((x): x is string => !!x)) || t('versions.syncSame')}
        </span>
      </button>
      <button type="button" disabled={!!busy} onClick={() => void sync()}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-2 py-2 text-[12px] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] disabled:opacity-40">
        <ArrowDownUp size={13} />{t('versions.sync')}
      </button>
    </div>
  ) : (
    <button type="button" disabled={!!busy} onClick={() => void begin()}
      className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40">
      <Users size={13} />{t('versions.share')}
    </button>
  );

  const cancel = { label: t('versions.cancel'), weight: 'quiet' as const, onClick: () => setAsking(null) };
  let question: React.ReactNode = null;
  if (asking?.kind === 'share') {
    question = (
      <Ask key="share" title={t('versions.shareTitle')} body={t('versions.shareBody')} onCancel={() => setAsking(null)}
        input={{ value: asking.url, onChange: (url) => setAsking({ kind: 'share', url }), placeholder: t('versions.shareAddress') }}
        actions={[cancel, { label: t('versions.shareConfirm'), weight: 'primary', disabled: !!busy || !asking.url.trim(), onClick: () => void share(asking.url.trim()) }]} />
    );
  } else if (asking?.kind === 'shared' && sharing) {
    question = (
      <Ask key="shared" title={t('versions.sharedTitle')} body={t('versions.sharedBody').replace('{url}', () => plain(sharing.url))} careful onCancel={() => setAsking(null)}
        actions={[
          { ...cancel, label: t('versions.close') },
          { label: t('versions.shareStop'), weight: 'secondary', disabled: !!busy, onClick: () => { setAsking(null); void history.share(null).then((r) => { if (r.ok) say({ text: t('versions.shareStopped') }); }); } },
          ...(sharing.undo ? [{ label: t('versions.syncUndo'), weight: 'secondary' as const, disabled: !!busy, onClick: () => { setAsking(null); void undo(); } }] : []),
        ]} />
    );
  } else if (asking?.kind === 'back') {
    question = (
      <Ask key="back" title={t('versions.backTitle')} body={t('versions.backBody').replace('{names}', () => listed(language, asking.parts.map(nameOf)))} careful onCancel={() => setAsking(null)}
        actions={[cancel, { label: t('versions.backConfirm'), weight: 'danger', disabled: !!busy, onClick: () => void sync({ back: asking.back }) }]} />
    );
  } else if (asking?.kind === 'choose') {
    const { conflicts, back } = asking;
    const choices = conflicts.flatMap((c) => (kept[c.key] ? c.files.map((f) => ({ ...f, keep: kept[c.key] })) : []));
    question = (
      <Ask key="choose" title={t('versions.chooseTitle')} body={t('versions.chooseBody')} careful onCancel={() => setAsking(null)}
        actions={[cancel, { label: t('versions.sync'), weight: 'primary', disabled: !!busy || conflicts.some((c) => !kept[c.key]), onClick: () => void sync({ choices, back }) }]}>
        <div className="mt-3 max-h-[45vh] space-y-2 overflow-y-auto">
          {conflicts.map((c) => {
            const by = c.by || t('versions.someone');
            return (
              <fieldset key={c.key} className="rounded-lg bg-[var(--bg-field)] px-3 py-2.5">
                <legend className="sr-only">{nameOf(c.name)}</legend>
                <p className="break-words text-[12.5px] font-medium text-[var(--text)]">{nameOf(c.name)}</p>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{t(c.gone === 'mine' ? 'versions.chooseGoneMine' : c.gone === 'theirs' ? 'versions.chooseGoneTheirs' : 'versions.chooseBoth').replace('{name}', () => by)}</p>
                <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
                  {(['mine', 'theirs'] as const).map((side) => (
                    <label key={side} className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--text)]">
                      <input type="radio" name={`keep ${c.key}`} checked={kept[c.key] === side} onChange={() => setKept((k) => ({ ...k, [c.key]: side }))} className="accent-[var(--text)]" />
                      {side === 'mine' ? t('versions.keepMine') : t('versions.keepTheirs').replace('{name}', () => by)}
                    </label>
                  ))}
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
