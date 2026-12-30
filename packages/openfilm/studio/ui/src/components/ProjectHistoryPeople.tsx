/** Who can open a shared film, and letting one more in, by their name on GitHub (studio/server/history-shelf.mjs peopleOf). */
import React from 'react';
import { Check, Copy, Loader2, X } from 'lucide-react';
import { useT } from '@/i18n';
import { historyApi, historyErrorText, type HistoryResult, type People } from '@/lib/project-history';
import { formatBytes } from '@/lib/project-sources';
import { FootageFolder } from './FootageFolder';
import { Ask } from './ProjectHistoryParts';
import { Tooltip } from './Tooltip';

export function SharedPeople({ projectId, url, footage, busy, onFootage, onSignIn, onStop, onClose }: {
  projectId: string; url: string; footage: string; busy: boolean; onFootage: (folder: string) => Promise<HistoryResult>; onSignIn: () => void; onStop: () => void; onClose: () => void;
}) {
  const t = useT();
  const [all, setAll] = React.useState<People | null>(null);
  const [who, setWho] = React.useState('');
  /* the person of that name, shown before they are let in: a name typed wrong is someone else's */
  const [found, setFound] = React.useState<{ login: string; name: string } | null>(null);
  const [leaving, setLeaving] = React.useState('');
  const [trouble, setTrouble] = React.useState('');
  const [working, setWorking] = React.useState(true);
  const [copied, setCopied] = React.useState(false);
  const here = React.useRef(true);
  React.useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const run = async <T,>(asked: Promise<HistoryResult<T>>, then: (body: T) => void) => {
    setWorking(true);
    setTrouble('');
    const result = await asked;
    if (!here.current) return;
    setWorking(false);
    if (result.ok) then(result.body);
    else if (result.code === 'signed-out') onSignIn();
    else setTrouble(historyErrorText(t, result, formatBytes));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => { void run(historyApi.people(projectId), setAll); }, [projectId]);

  if (found) {
    return (
      <Ask key="invite" title={t('versions.inviteTitle').replace('{name}', () => found.name)} body={t('versions.inviteBody').replace('{login}', () => found.login)} careful onCancel={() => setFound(null)}
        actions={[
          { label: t('versions.cancel'), weight: 'quiet', onClick: () => setFound(null) },
          { label: t('versions.invite'), weight: 'primary', disabled: working, onClick: () => { setFound(null); void run(historyApi.changePeople(projectId, { add: found.login }), (body) => { setAll(body); setWho(''); }); } },
        ]} />
    );
  }
  if (leaving) {
    return (
      <Ask key="remove" title={t('versions.removeTitle').replace('{name}', () => leaving)} body={t('versions.removeBody')} careful onCancel={() => setLeaving('')}
        actions={[
          { label: t('versions.cancel'), weight: 'quiet', onClick: () => setLeaving('') },
          { label: t('versions.removeConfirm'), weight: 'danger', disabled: working, onClick: () => { setLeaving(''); void run(historyApi.changePeople(projectId, { remove: leaving }), setAll); } },
        ]} />
    );
  }
  /* all they need, to be sent to them as it is: where the film is, and which folder to choose */
  const invitation = t('versions.invitation').replace('{url}', () => url).replace('{folder}', () => footage.split(/[\\/]/).filter(Boolean).pop() ?? footage);
  const address = url.replace(/^https:\/\//, '');
  const canInvite = !!all?.owner;
  return (
    <Ask key="people" title={t('versions.peopleTitle')} onCancel={onClose}
      trouble={trouble}
      body={canInvite ? t('versions.peopleBody') : all?.people.length ? t('versions.peopleOthers') : undefined}
      input={canInvite ? { value: who, onChange: setWho, placeholder: t('versions.person') } : undefined}
      actions={[
        { label: t('versions.shareStop'), weight: 'quiet', disabled: busy || working, onClick: onStop },
        { label: t('versions.close'), weight: 'secondary', onClick: onClose },
        ...(canInvite ? [{ label: t('versions.invite'), weight: 'primary' as const, working: working && !!who.trim(), disabled: busy || working || !who.trim(), onClick: () => void run(historyApi.findPerson(projectId, who.trim()), (body) => setFound(body.found)) }] : []),
      ]}>
      {!all && working ? <Loader2 size={14} className="mt-3 animate-spin text-[var(--text-faint)]" /> : null}
      {all?.people.length ? (
        <ul className="mt-3 max-h-[30vh] overflow-y-auto rounded-lg bg-[var(--bg-field)] py-1">
          {all.people.map((p) => (
            <li key={p.login} className="flex min-h-8 items-center gap-2 px-3 py-1 text-[12.5px] text-[var(--text)]">
              <span className={`min-w-0 flex-1 truncate ${p.waiting ? 'text-[var(--text-muted)]' : ''}`}>{p.login}</span>
              {p.me || p.waiting ? <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{t(p.me ? 'versions.you' : 'versions.invited')}</span> : null}
              {canInvite && !p.me ? (
                <Tooltip label={t('versions.removePerson').replace('{name}', () => p.login)}>
                  <button type="button" disabled={working} aria-label={t('versions.removePerson').replace('{name}', () => p.login)}
                    onClick={() => setLeaving(p.login)}
                    className="shrink-0 rounded p-1 text-[var(--text-faint)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-40"><X size={12} /></button>
                </Tooltip>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--text-muted)]">{t('versions.peopleAddress')}</p>
      <div className="mt-1.5 flex items-center gap-2 rounded-lg bg-[var(--bg-field)] py-1 pl-3 pr-1">
        <span className="min-w-0 flex-1 select-all truncate text-[12px] text-[var(--text)]" title={address}>{address}</span>
        <button type="button" onClick={() => { void navigator.clipboard?.writeText(invitation).then(() => setCopied(true), () => {}); }}
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
          {copied ? <Check size={12} /> : <Copy size={12} />}{t(copied ? 'versions.copiedAddress' : 'versions.copyAddress')}
        </button>
      </div>
      <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--text-muted)]">{t('versions.footageHere')}</p>
      <FootageFolder value={footage} disabled={busy || working} onChange={(folder) => void run(onFootage(folder), () => {})} />
    </Ask>
  );
}
