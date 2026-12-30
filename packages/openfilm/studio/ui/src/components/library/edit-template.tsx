import { Pencil } from 'lucide-react';
import { useColumnText } from '@/i18n/library-columns';
import { openProject } from '@/lib/navigate';
import { openTemplate } from '@/lib/own-packs';
import type { WorkspaceResource } from '@/lib/workspace-resources';
import type { ContextMenuItem } from '../ContextMenu';

/** Whether a file of the library is a motion graphic kept as a template, which can be changed by itself. */
export const isGraphicTemplate = (file: Pick<WorkspaceResource, 'bundle'>): boolean => Boolean(file.bundle?.graphic && file.bundle.id);

/** "Edit template", for one of those (nothing, for anything else): it opens by itself, out of every film. */
export function useEditTemplate(failed: (error: unknown) => void): (files: readonly WorkspaceResource[]) => (ContextMenuItem & { onSelect: () => void })[] {
  const words = useColumnText();
  return ([file, ...more]) => (file && !more.length && isGraphicTemplate(file) ? [{
    id: 'edit-template', icon: <Pencil size={14} />, label: words('editTemplate'), onSelect: () => void openTemplate(file.path).then(openProject, failed),
  }] : []);
}
