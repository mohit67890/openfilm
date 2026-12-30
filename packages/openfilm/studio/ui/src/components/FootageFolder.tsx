/** The folder on a shared disk a shared film's videos, sounds and pictures go through (studio/server/history-shelf.mjs), as this computer has it. */
import React from 'react';
import { HardDrive } from 'lucide-react';
import { useT } from '@/i18n';
import { api } from '@/api';
import { studioHost } from '@/lib/host';

/** The system's own dialog, to choose it: null when it was closed. */
export const pickFootageFolder = (t: (key: string) => string, at = ''): Promise<string | null> => {
  const ask = { title: t('versions.footagePick'), button: t('settings.storage.pickButton'), ...(at ? { at } : {}) };
  return Promise.resolve(studioHost?.folders?.pick ? studioHost.folders.pick(ask) : api.pickFolder(ask.title, ask.at));
};

export function FootageFolder({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (folder: string) => void }) {
  const t = useT();
  const [failed, setFailed] = React.useState(false);
  const pick = () => {
    setFailed(false);
    pickFootageFolder(t, value).then((picked) => { if (picked) onChange(picked); }, () => setFailed(true));
  };
  return (
    <>
      <div className="mt-1.5 flex items-center gap-2 rounded-lg bg-[var(--bg-field)] py-1 pl-3 pr-1" data-footage-folder="">
        <HardDrive size={13} className="shrink-0 text-[var(--text-faint)]" />
        {/* too long, its start is cut: the folder's own name is at the end */}
        {value ? <span dir="rtl" className="min-w-0 flex-1 truncate text-left text-[12px] text-[var(--text)]" title={value}><bdi dir="ltr">{value}</bdi></span>
          : <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-muted)]">{t('versions.footageNone')}</span>}
        <button type="button" disabled={disabled} onClick={pick}
          className="shrink-0 rounded-md px-2 py-1 text-[11.5px] text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:opacity-40">{t(value ? 'versions.footageChange' : 'media.chooseFolder')}</button>
      </div>
      {failed ? <p role="alert" className="mt-1.5 text-[11.5px] text-[var(--err)]">{t('versions.errorGeneric')}</p> : null}
    </>
  );
}
