/** Where a page's code goes wrong: what its browser said, and the line of the file (null: not known). */
export interface Problem { message: string; line: number | null }

/** A clip's file, by its path beside film.html. */
export const pathOf = (src: string): string => src.split('#')[0]!.split('?')[0]!;

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
/** Whether a script tag holds code of the page's own that runs (a `src` has none; JSON, an import map or a shader's text is data). */
const runs = (attrs: string): boolean => {
  if (/\ssrc\s*=/i.test(attrs)) return false;
  const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs)?.[1]?.toLowerCase();
  return !type || type === 'module' || /javascript$/.test(type);
};

/**
 * `html` with each script's code put down as many lines as it is into the file: written into a window
 * (film-pages.mjs `?film-draft`), the browser counts a script's lines from its own tag, and an error is to be shown at
 * the file's.
 */
export const withLines = (html: string): string => html.replace(SCRIPT, (tag, attrs: string, _code, at: number) => {
  if (!runs(attrs)) return tag;
  const start = at + tag.indexOf('>') + 1;
  return `${html.slice(at, start)}${'\n'.repeat(html.slice(0, start).split('\n').length - 1)}${html.slice(start, at + tag.length)}`;
});

/**
 * What a page said went wrong, with the line of its file when it is in the file itself (not in a script it loads). A
 * page written into its window is `<anonymous>` in a stack; so is Studio's bridge, whose `drawn` calls the page's frame.
 */
export function problemOf(said: { message?: unknown; line?: unknown; file?: unknown; stack?: unknown }): Problem {
  /* (one that does not parse is said as failing to be written, as draftPage puts it in the window) */
  const message = String(said.message ?? '').replace(/^Uncaught (\(in promise\) )?/, '').replace("Failed to execute 'write' on 'Document': ", '');
  const own = /film-draft|^(<anonymous>)?$/.test(String(said.file ?? ''));
  if (own && Number(said.line) > 0) return { message, line: Number(said.line) };
  const line = /(?:film-draft[^\s):]*|<anonymous>):(\d+):\d+/.exec(String(said.stack ?? '').split(/\n\s*at (?:async )?drawn /)[0]!)?.[1];
  return { message, line: line ? Number(line) : null };
}
