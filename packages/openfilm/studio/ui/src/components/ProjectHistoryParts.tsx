/** What the version history window is made of (ProjectHistoryControls): a version's line, a file's, and a question over it. */
import React from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Clock3, File, History, Loader2, RotateCcw, Save } from 'lucide-react';
import type { Change, HistoryVersionType, Version } from '@/lib/project-history';
import { Card, CardActions, CardButton } from './Card';
import { Tooltip } from './Tooltip';

const ICONS: Record<HistoryVersionType, typeof Save> = { manual: Save, auto: Clock3, restore: RotateCcw, other: History };

/**
 * A version in the list: its name, when it was saved and what it changed. `small`: one made on its own, on one line,
 * so the versions the person saved stand out among them.
 */
export function VersionRow({ version, type, name, time, by, said, badges, small, chosen, select, onOpen }: {
  version: Version;
  type: HistoryVersionType;
  name: string;
  time: string;
  /** Whose work it is, in a shared film; '': not said. */
  by: string;
  /** What it changed, or how long a deleted one is still there. */
  said: string;
  /** What marks it out: the project is at it, it is not sent to the others yet. */
  badges: string[];
  small: boolean;
  chosen: boolean;
  /** Versions are being picked: its box, `why` it cannot be when it cannot. */
  select?: { label: string; on: boolean; disabled: boolean; why?: string; onChange: () => void };
  onOpen: () => void;
}) {
  const Icon = version.name && type === 'manual' ? Bookmark : ICONS[type];
  const mark = badges.length ? badges.map((badge) => (
    <span key={badge} className="shrink-0 rounded bg-[var(--bg-field)] px-1.5 text-[9px] leading-[17px] text-[var(--text-muted)]">{badge}</span>
  )) : null;
  const told = [by, said].filter(Boolean).join(' · ');
  return (
    <div className="flex items-start gap-1">
      {select ? (
        <input type="checkbox" checked={select.on} disabled={select.disabled} aria-label={select.label} title={select.why} onChange={select.onChange}
          className={`ml-1 h-3.5 w-3.5 shrink-0 accent-[var(--text)] disabled:opacity-30 ${small ? 'mt-2' : 'mt-4'}`} />
      ) : null}
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={chosen}
        className={`relative flex min-w-0 flex-1 gap-2.5 rounded-xl px-3 text-left transition ${small ? 'items-center py-1.5' : 'mb-1 items-start py-3'} ${
          chosen ? 'bg-[var(--bg-raised)] shadow-[var(--shadow-sm)]' : 'hover:bg-[var(--bg-hover)]'
        }`}
      >
        {chosen ? (
          <span aria-hidden className={`absolute left-0 w-0.5 rounded-full bg-[var(--accent)] ${small ? 'bottom-2 top-2' : 'bottom-4 top-4'}`} />
        ) : null}
        {small ? (
          <>
            <span className="flex w-7 shrink-0 justify-center text-[var(--text-faint)]"><Icon size={11} /></span>
            <span className={`min-w-0 flex-1 truncate text-[11px] leading-[18px] ${chosen ? 'text-[var(--text)]' : 'text-[var(--text-faint)]'}`} title={told ? `${name} · ${told}` : name}>
              <span className="tabular-nums">{time}</span>
              <span aria-hidden> · </span>
              <span>{name}</span>
              {told ? <><span aria-hidden> · </span><span>{told}</span></> : null}
            </span>
            {mark}
          </>
        ) : (
          <>
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-field)] text-[var(--text-faint)]"><Icon size={13} /></span>
            <span className="min-w-0 flex-1">
              <span className={`line-clamp-2 break-words text-[12px] font-medium leading-relaxed ${chosen ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`} title={name}>{name}</span>
              {/* each part has its dot before it, and the one that begins a line is cut off with the margin: none is left hanging */}
              <span className="mt-1 block overflow-hidden text-[10px] leading-relaxed text-[var(--text-faint)]">
                <span className="-ml-2.5 flex flex-wrap [&>span]:relative [&>span]:pl-2.5 [&>span]:before:absolute [&>span]:before:left-1 [&>span]:before:content-['·']">
                  <span className="tabular-nums">{time}</span>
                  {told ? <span className="min-w-0 break-words">{told}</span> : null}
                </span>
              </span>
              {mark ? <span className="mt-1.5 flex gap-1">{mark}</span> : null}
            </span>
          </>
        )}
      </button>
    </div>
  );
}

/** A file a version changed; `back`: puts it back as it was there, on its own. `called`: said in place of its name, for one line that is several. */
export function FileRow({ file, called, state, back }: { file: Change; called?: string; state: string; back?: { label: string; disabled: boolean; run: () => void } }) {
  const slash = file.path.lastIndexOf('/');
  const name = called ?? file.path.slice(slash + 1),
    dir = called ? '' : file.path.slice(0, Math.max(0, slash));
  const color = { added: 'var(--ok)', modified: 'var(--text-muted)', deleted: 'var(--err)' }[file.change];
  return (
    <li className="group flex min-h-8 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)]" title={called ?? file.path}>
      <File size={13} className="shrink-0 text-[var(--text-faint)]" />
      <span className={`min-w-0 shrink truncate text-[12px] text-[var(--text-muted)] ${file.change === 'deleted' ? 'line-through' : ''}`}>{name}</span>
      {dir ? <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-faint)]">{dir}</span> : <span className="flex-1" />}
      {back ? (
        <Tooltip label={back.label}>
          <button type="button" disabled={back.disabled} onClick={back.run} aria-label={`${back.label}: ${called ?? file.path}`}
            className="shrink-0 rounded p-1 text-[var(--text-muted)] opacity-0 outline-none transition hover:bg-[var(--bg-raised)] hover:text-[var(--text)] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--text)]/30 disabled:pointer-events-none group-hover:opacity-100">
            <RotateCcw size={12} />
          </button>
        </Tooltip>
      ) : null}
      <span className="shrink-0 text-[10px]" style={{ color }}>{state}</span>
    </li>
  );
}

/**
 * The keys stay in a window while it is `on`: a button that goes away once pressed, or is off while its action runs, would
 * leave them to the page behind, where Delete takes a clip away.
 */
export function useKeysKept(box: React.RefObject<HTMLElement | null>, on = true) {
  React.useEffect(() => {
    if (!on) return;
    const has = document.activeElement;
    if (!has || has === document.body || (box.current?.contains(has) && has.matches(':disabled'))) box.current?.focus({ preventScroll: true });
  });
}

/**
 * A question in the middle of the window: a few words, maybe a field, and its choices. The last one is the default, but
 * for what cannot be undone (`careful`): Enter then leaves things as they are.
 */
export function Ask({
  title,
  body,
  input,
  trouble,
  actions,
  careful = false,
  wide = false,
  onCancel,
  children,
}: {
  title: string;
  body?: string;
  input?: { value: string; onChange: (value: string) => void; placeholder: string; /** said over the field */ label?: string };
  /** Why it did not go through, over the buttons. */
  trouble?: string;
  actions: Array<{
    label: string;
    weight: 'primary' | 'secondary' | 'quiet' | 'danger';
    disabled?: boolean;
    /** pressed, and on its way */
    working?: boolean;
    onClick: () => void;
  }>;
  careful?: boolean;
  /** Room for two videos beside each other. */
  wide?: boolean;
  onCancel: () => void;
  /** What is chosen among, between the words and the buttons. */
  children?: React.ReactNode;
}) {
  const field = React.useRef<HTMLInputElement>(null);
  const fieldId = React.useId();
  const first = React.useRef<HTMLButtonElement>(null);
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (input ? field.current : first.current)?.focus();
    if (input) field.current?.select();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
      if (e.key === 'Tab') {
        const controls = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input') ?? [])];
        const start = controls[0],
          end = controls.at(-1);
        if (e.shiftKey && document.activeElement === start) {
          e.preventDefault();
          end?.focus();
        } else if (!e.shiftKey && document.activeElement === end) {
          e.preventDefault();
          start?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous?.isConnected && !(previous instanceof HTMLButtonElement && previous.disabled)) previous.focus();
      else document.querySelector<HTMLButtonElement>('[data-history-close]')?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useKeysKept(root);
  const main = actions[actions.length - 1];
  return createPortal(
    <div
      className="fixed inset-0 z-[10100] flex items-center justify-center bg-[var(--dialog-shade)] p-4"
      style={{ animation: 'openfilm-rise 0.16s ease-out both' }}
      onClick={onCancel}
    >
      <div
        ref={root}
        tabIndex={-1}
        className={`w-full rounded-[12px] shadow-[var(--dialog-shadow)] outline-none ${wide ? 'max-w-[860px]' : 'max-w-[440px]'}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <Card title={title} body={body} onClose={onCancel}>
          {input ? (
            <form
              className="mt-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (main && !main.disabled) main.onClick();
              }}
            >
              {input.label ? <label htmlFor={fieldId} className="mb-1.5 block text-[11.5px] text-[var(--text-muted)]">{input.label}</label> : null}
              <input
                id={fieldId}
                ref={field}
                value={input.value}
                onChange={(e) => input.onChange(e.target.value)}
                placeholder={input.placeholder}
                aria-label={input.label ? undefined : input.placeholder}
                maxLength={200}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') e.stopPropagation();
                }}
                className="h-8 w-full rounded-lg bg-[var(--bg-field)] px-2.5 text-[12.5px] text-[var(--text)] outline-none placeholder:text-[var(--text-faint)] focus:ring-1 focus:ring-[var(--border-strong)]"
              />
            </form>
          ) : null}
          {children}
          {trouble ? <p role="alert" className="mt-3 break-words text-[12px] leading-relaxed text-[var(--err)]">{trouble}</p> : null}
          <CardActions className="flex-wrap">
            {actions.map((a, i) => (
              <CardButton
                key={a.label}
                ref={i === (careful ? 0 : actions.length - 1) ? first : undefined}
                weight={a.weight}
                disabled={a.disabled}
                onClick={a.onClick}
              >
                {a.working ? <Loader2 size={13} className="animate-spin" /> : null}{a.label}
              </CardButton>
            ))}
          </CardActions>
        </Card>
      </div>
    </div>,
    document.body
  );
}
