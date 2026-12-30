/**
 * Signing in to GitHub, asked where it is needed (sharing a film, opening one that is private): a code is copied, GitHub's
 * page opens, and once the person said yes there `onDone` goes on with what they were doing.
 */
import React from 'react';
import { Loader2 } from 'lucide-react';
import { useT } from '@/i18n';
import { githubSignIn, installGit } from '@/lib/github-account';
import { Ask } from './ProjectHistoryParts';

const EVERY_MS = 1500;
const openPage = (url: string) => { window.open(url, '_blank', 'noopener'); };

export function GitHubSignIn({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const [step, setStep] = React.useState<{ is: 'ask' | 'starting' | 'no-gh' | 'failed' } | { is: 'code'; code: string; url: string; opened: boolean }>({ is: 'ask' });
  const [getting, setGetting] = React.useState(false);
  const done = React.useRef(onDone);
  done.current = onDone;
  const waiting = step.is === 'code';
  React.useEffect(() => {
    if (!waiting) return;
    let live = true;
    const timer = setInterval(() => void githubSignIn.state().then((r) => {
      if (!live || !r.ok || r.body.state === 'waiting') return;
      live = false;
      if (r.body.state === 'done') done.current(); else setStep({ is: 'failed' });
    }), EVERY_MS);
    return () => { live = false; clearInterval(timer); };
  }, [waiting]);
  const begin = async () => {
    setStep({ is: 'starting' });
    const r = await githubSignIn.begin();
    setStep(r.ok ? { is: 'code', ...r.body, opened: false } : { is: r.code === 'no-gh' ? 'no-gh' : 'failed' });
  };
  const cancel = () => { void githubSignIn.stop(); onCancel(); };
  const quiet = { label: t('versions.cancel'), weight: 'quiet' as const, onClick: cancel };
  if (step.is === 'code') {
    return (
      <Ask key="code" title={t('versions.signInTitle')} body={t('versions.signInCode')} onCancel={cancel}
        actions={[quiet, {
          label: t(step.opened ? 'versions.signInOpenAgain' : 'versions.signInOpen'), weight: step.opened ? 'secondary' : 'primary',
          onClick: () => { void navigator.clipboard?.writeText(step.code).catch(() => {}); openPage(step.url); setStep({ ...step, opened: true }); },
        }]}>
        <p data-sign-in-code="" className="mt-3 select-all rounded-lg bg-[var(--bg-field)] py-3 text-center font-mono text-[20px] tracking-[0.18em] text-[var(--text)]">{step.code}</p>
        {step.opened ? <p role="status" className="mt-2 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]"><Loader2 size={12} className="animate-spin" />{t('versions.signInWaiting')}</p> : null}
      </Ask>
    );
  }
  return (
    <Ask key={step.is === 'no-gh' ? 'no-gh' : 'ask'} title={t('versions.signInTitle')} onCancel={cancel}
      body={t(step.is === 'no-gh' ? 'versions.signInHelper' : step.is === 'failed' ? 'versions.signInFailed' : 'versions.signInBody')}
      actions={[quiet,
        ...(step.is === 'no-gh' ? [{ label: t('versions.signInGetHelper'), weight: 'secondary' as const, working: getting, disabled: getting,
          onClick: () => { setGetting(true); void githubSignIn.installer().then((url) => { setGetting(false); openPage(url); }); } }] : []),
        { label: t(step.is === 'no-gh' || step.is === 'failed' ? 'versions.retry' : 'versions.signIn'), weight: 'primary', working: step.is === 'starting', disabled: step.is === 'starting', onClick: () => void begin() }]} />
  );
}

/** Git is not on this computer, and sharing or getting a film needs it: the system's own window that installs it, then once more. */
export function GitNeeded({ onAgain, onCancel }: { onAgain: () => void; onCancel: () => void }) {
  const t = useT();
  return (
    <Ask key="git" title={t('versions.gitTitle')} body={t('versions.gitBody')} onCancel={onCancel}
      actions={[
        { label: t('versions.cancel'), weight: 'quiet', onClick: onCancel },
        { label: t('versions.gitInstall'), weight: 'secondary', onClick: () => void installGit() },
        { label: t('versions.retry'), weight: 'primary', onClick: onAgain },
      ]} />
  );
}
