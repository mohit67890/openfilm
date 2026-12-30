/**
 * One graphic of the timeline, one page: what is changed in it (its times, its colors, its code) is written into its
 * page, so a copy of it gets a page of its own beside the first (`title.html` → `title 2.html`), where what it loads
 * is found as before. The pieces of a split graphic are one graphic still, and stay on one page.
 */
import { filmApi, isGraphicPage, type Clip, type Op, type OutsideStep } from '@openfilm/film/page';
import { ApiError } from 'openfilm/studio';

/** `text` written as a page of its own beside the one at `src`, under the first free name; `step`: taken away, and put there again. */
export async function writeBeside(projectId: string, src: string, text: string): Promise<{ path: string; step: OutsideStep }> {
  const dot = src.lastIndexOf('.'), slash = src.lastIndexOf('/');
  const file = dot > slash ? src.slice(slash + 1, dot) : src.slice(slash + 1), ext = dot > slash ? src.slice(dot) : '.html';
  /* a scene in its own folder is called after the folder (openfilm/studio pageName), and so is its copy */
  const stem = src.slice(0, slash + 1) + (file === 'index' && slash > 0 ? src.slice(src.lastIndexOf('/', slash - 1) + 1, slash) : file.replace(/ \d+$/, ''));
  for (let k = 2; ; k++) {
    const path = `${stem} ${k}${ext}`;
    const rev = await filmApi.writePage(projectId, path, text, null).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 409 && k < 200) return null;
      throw e;
    });
    if (rev == null) continue;
    return {
      path,
      step: {
        /* written since (the agent): kept, the clip goes back to the page it showed */
        undo: () => filmApi.writePage(projectId, path, null, rev, true).then(() => null, () => null),
        redo: () => filmApi.writePage(projectId, path, text, null).then(() => null),
      },
    };
  }
}

/** Several files written as one step. */
export const inOneStep = (steps: readonly OutsideStep[]): OutsideStep => ({
  undo: async () => { for (const st of [...steps].reverse()) { const why = await st.undo(); if (why) return why; } return null; },
  redo: async () => { for (const st of steps) { const why = await st.redo(); if (why) return why; } return null; },
});

type Copy = { op: Extract<Op, { op: 'insert' }>; clip: Partial<Clip> & { src: string }; page: string };

/** The graphics `ops` put in that are in the film already (`clips`), or come from another film (`elsewhere`). */
export function graphicCopies(ops: readonly Op[], clips: readonly Clip[], elsewhere = false): Copy[] {
  const used = new Set(clips.map((c) => pageOf(c.src)));
  return ops.flatMap((op) => {
    if (op.op !== 'insert') return [];
    const clip = op.from != null ? clips.find((c) => c.id === op.from) : op.clip;
    return clip && isGraphicPage(clip.src) && (elsewhere || used.has(pageOf(clip.src))) ? [{ op, clip, page: pageOf(clip.src) }] : [];
  });
}
const pageOf = (src: string) => src.split(/[?#]/)[0]!;

/** `ops` with a page of its own for each of `copies` (pieces of one page: one between them), and the step they are; or why not. */
export async function withOwnPages(projectId: string, ops: readonly Op[], copies: readonly Copy[]): Promise<{ ops: Op[]; step: OutsideStep } | string> {
  const made = new Map<string, { path: string; step: OutsideStep }>();
  const step = () => inOneStep([...made.values()].map((m) => m.step));
  try {
    for (const { page } of copies) {
      if (!made.has(page)) made.set(page, await writeBeside(projectId, page, (await filmApi.readPage(projectId, page)).text));
    }
  } catch (e) {
    await step().undo();
    return e instanceof Error ? e.message : String(e);
  }
  return {
    step: step(),
    ops: ops.map((op) => {
      const copy = copies.find((c) => c.op === op);
      if (!copy) return op;
      const { from: _from, ...rest } = copy.op, { id: _id, ...clip } = structuredClone(copy.clip);
      return { ...rest, clip: { ...clip, src: made.get(copy.page)!.path + clip.src.slice(copy.page.length) } } as Op;
    }),
  };
}
