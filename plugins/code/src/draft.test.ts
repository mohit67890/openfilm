import { test } from 'node:test';
import assert from 'node:assert/strict';
import { problemOf, withLines } from './draft.ts';

test('each script that runs starts at the line it has in the file, and nothing else is changed', () => {
  const html = '<title>a</title>\n<script type="importmap">\n{}</script>\n<script src="x.js"></script>\n<style>\n</style>\n<script type="module">one\ntwo</script>\n<p>\n<script>three</script>';
  const out = withLines(html);
  const [module, last] = [...out.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  const line = (text: string, of: string) => text.slice(0, text.indexOf(of)).split('\n').length;
  assert.equal(line(module!, 'one'), line(html, 'one'));
  assert.equal(line(module!, 'two'), line(html, 'two'));
  assert.equal(line(last!, 'three'), line(html, 'three'));
  assert.ok(out.includes('<script type="importmap">\n{}</script>\n<script src="x.js"></script>'));
});

test('a line is given only for what is in the file itself', () => {
  assert.deepEqual(problemOf({ message: "Uncaught SyntaxError: Failed to execute 'write' on 'Document': Unexpected token '}'", file: 'http://x/a.html?film-draft=1', line: 7 }), { message: "SyntaxError: Unexpected token '}'", line: 7 });
  assert.equal(problemOf({ message: 'no', file: 'http://x/lib.js', line: 7 }).line, null);
  const player = '\n    at drawn (<anonymous>:101:13)\n    at draw (<anonymous>:255:63)';
  assert.equal(problemOf({ message: 'no', stack: `Error: no\n    at Object.frame (<anonymous>:521:5)${player}` }).line, 521);
  assert.equal(problemOf({ message: 'no', stack: `Error: no\n    at lib (http://x/lib.js:1:2)\n    at Object.frame (<anonymous>:9:5)${player}` }).line, 9);
  assert.equal(problemOf({ message: 'no', stack: `Error: no\n    at Object.frame (http://x/anim.js:3:5)${player}` }).line, null, "not a line of Studio's player");
});
