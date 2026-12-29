/**
 * What a graphic's file says that can be changed without reading its code: the words on it, its colors, when things
 * happen, and the numbers its script names (`const SPEED = 2`). Read from the text and changed in it, so nothing has to
 * be set up in the page, and a change is one of the file as one made in the code is.
 *
 * Pure: no DOM, so `node --test` runs it.
 */
export interface Control {
  /** `time`: a number an element carries (`data-at="2.8"`); `number`: one the script names. */
  kind: 'words' | 'color' | 'time' | 'number';
  /** What the file calls it. */
  name: string;
  /** The comment over a script's numbers (else ''): what they are, in its author's words. */
  group: string;
  value: string;
  /** A color the page keeps in a custom property of its root (`--gold`), and uses from there. */
  variable?: string;
  /** Every place of the file that says it, in order. */
  at: [from: number, to: number][];
}

const ATTRS = `(?:"[^"]*"|'[^']*'|[^'">])*`;
const TOKEN = new RegExp(`<!--[\\s\\S]*?-->|<(script|style|title|textarea|template)\\b(${ATTRS})>([\\s\\S]*?)</\\1\\s*>|</?[a-z][^\\s/>"']*(${ATTRS})>|<![^>]*>|[^<]+`, 'dgi');
const ATTR = /([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/dgi;
const COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([^()$]*\)|(?<![\w-])(?:white|black)(?![\w-])/gi;
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)/;
const only = (of: RegExp) => new RegExp(`^(?:${of.source})$`, 'i');
const ONE_COLOR = only(COLOR), ONE_NUMBER = only(NUMBER);

/** What is matched made blank, everything else where it was. */
const without = (text: string, what: RegExp) => text.replace(what, (m) => ' '.repeat(m.length));
/** `PHARMA_OUT`, `caSheet`, `--gold`: Pharma out, Ca sheet, Gold. */
const nameOf = (id: string) => {
  const said = id.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_\s]+/g, ' ').trim().toLowerCase();
  return said.charAt(0).toUpperCase() + said.slice(1);
};

/* words with nothing in them are kept as a space of no width: their place in the file stays, to be filled again */
const EMPTY = '&#8203;';
const SAID: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&nbsp;': '\u00a0', '&amp;': '&', [EMPTY]: '' };
const read = (html: string) => html.replace(/[ \t\r\n]+/g, ' ').replace(/&(?:lt|gt|nbsp|amp|#8203);/g, (m) => SAID[m]!);
const written = (words: string) => words.trim().replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;') || EMPTY;

export function controlsOf(html: string): Control[] {
  const words: Control[] = [], vars: Control[] = [], colors: Control[] = [], times: Control[] = [], numbers: Control[] = [];

  /** A color, by its variable; else with the others written the same. */
  const color = (value: string, from: number, name: string, variable = '') => {
    const list = variable ? vars : colors, known = list.find((c) => c.value.toLowerCase() === value.toLowerCase() && (!variable || c.name === name));
    if (known) known.at.push([from, from + value.length]);
    else list.push({ kind: 'color', name, group: '', value, ...(variable ? { variable } : {}), at: [[from, from + value.length]] });
  };
  const css = (text: string, start: number) => {
    const plain = without(without(text, /\/\*[\s\S]*?\*\//g), /url\([^)]*\)/gi);
    for (const m of plain.matchAll(/(-?-?[a-z][\w-]*)\s*:([^;{}]+)(?=[;}]|$)/gi)) {
      const from = start + m.index + m[0].length - m[2]!.length;
      for (const c of m[2]!.matchAll(COLOR)) color(c[0], from + c.index, nameOf(m[1]!), m[1]!.startsWith('--') && c[0] === m[2]!.trim() ? m[1] : '');
    }
  };
  const script = (text: string, start: number) => {
    const quiet = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (m, at: number) => {
      const said = m.slice(1, -1);
      /* (`'#add'` given to a finder of elements is a name, not a color) */
      if (!m.startsWith('/') && ONE_COLOR.test(said) && !/(?:\$|querySelector(?:All)?|closest|matches)\(\s*$/.test(text.slice(0, at))) color(said, start + at + 1, '');
      return m.replace(/[^\n]/g, ' ');
    });
    for (const statement of quiet.matchAll(/\b(?:const|let|var)\s([^;]*)/g)) {
      const from = statement.index + statement[0].length - statement[1]!.length, end = statement.index + statement[0].length;
      const said = /^;?[ \t]*\/\/([^\n]*)/.exec(text.slice(end))?.[1] ?? /(?:\/\/([^\n]*)|\/\*([\s\S]*?)\*\/)\s*$/.exec(text.slice(0, statement.index))?.slice(1).find(Boolean) ?? '';
      const group = said.replace(/\s+/g, ' ').trim();
      for (const m of statement[1]!.matchAll(/(?<=^|,)\s*([A-Z][A-Z\d_]*)\s*=\s*(-?[\d.]+|\[[-\d.,\s]+\])\s*(?=,|\n|$)/g)) {
        const list = m[2]!.startsWith('['), at = from + m.index + m[0].lastIndexOf(m[2]!);
        [...m[2]!.matchAll(new RegExp(NUMBER, 'g'))].forEach((n, i) => numbers.push({
          kind: 'number', name: nameOf(m[1]!) + (list ? ` ${i + 1}` : ''), group, value: n[0], at: [[start + at + n.index, start + at + n.index + n[0].length]],
        }));
      }
    }
  };

  for (const token of html.matchAll(TOKEN)) {
    const places = token.indices!, tag = token[1]?.toLowerCase();
    if (tag === 'style') css(token[3]!, places[3]![0]);
    else if (tag === 'script') { if (!/\ssrc\s*=|\stype\s*=\s*["']?(?!module|text\/javascript)[\w/]/i.test(token[2]!)) script(token[3]!, places[3]![0]); }
    if (token[4]) {
      const next = /^([^<]*)/.exec(html.slice(token.index + token[0].length))![1]!, own = [...token[4].matchAll(ATTR)];
      const called = read(next).trim() || nameOf(own.find((a) => a[1] === 'id')?.[2] ?? '');
      for (const attr of own) {
        const value = attr[2] ?? attr[3]!, name = attr[1]!.toLowerCase(), from = places[4]![0] + (attr.indices![2] ?? attr.indices![3])![0];
        if (name === 'style') css(value, from);
        else if (/^(?:fill|stroke|color|stop-color|flood-color)$/.test(name) && ONE_COLOR.test(value)) color(value, from, nameOf(name));
        else if (name.startsWith('data-') && ONE_NUMBER.test(value)) {
          const which = nameOf(name.slice(5));
          times.push({ kind: 'time', name: name === 'data-at' && called ? called : `${called} · ${which.toLowerCase()}`.replace(/^ · /, ''), group: '', value, at: [[from, from + value.length]] });
        }
      }
    } else if (!token[0].startsWith('<') && token[0].trim()) {
      const said = token[0].trim(), from = token.index + token[0].indexOf(said);
      words.push({ kind: 'words', name: '', group: '', value: read(said), at: [[from, from + said.length]] });
    }
  }
  return [...words, ...vars, ...colors, ...times, ...numbers];
}

/** The file with one of them changed, everywhere it is said. */
export function withValue(html: string, control: Control, value: string): string {
  const said = control.kind === 'words' ? written(value) : value;
  return control.at.reduceRight((text, [from, to]) => text.slice(0, from) + said + text.slice(to), html);
}
