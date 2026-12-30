/** What the film is posted with, as an agent reads and writes it (`openfilm film social`). */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { social } from '../actions.mjs';
import { filmHtml } from '../lib/film-doc.mjs';

const root = mkdtempSync(join(tmpdir(), 'of-social-')), tab = join(root, 'timelines', 'Short');
after(() => rmSync(root, { recursive: true, force: true }));
for (const dir of [root, tab]) {
  mkdirSync(join(dir, '.openfilm'), { recursive: true });
  writeFileSync(join(dir, 'film.html'), filmHtml({ tracks: [] }));
}

test('titles and a description are the whole project\'s, from any timeline; what is not given stays', async () => {
  assert.deepEqual((await social({}, { cwd: root })).data, { titles: [], description: '' });
  assert.equal(existsSync(join(root, '.openfilm/social.json')), false, 'reading writes nothing');
  await social({ titles: [' One\n title ', '', 'Two'] }, { cwd: tab });
  await social({ description: 'First line\r\nsecond' }, { cwd: root });
  const { ok, data, lines } = await social({}, { cwd: tab });
  assert.equal(ok, true);
  assert.deepEqual(data, { titles: ['One title', 'Two'], description: 'First line\nsecond' });
  assert.deepEqual(lines, ['Title 1: One title', 'Title 2: Two', 'Description:', 'First line\nsecond']);
  assert.equal(existsSync(join(tab, '.openfilm/social.json')), false);
  await assert.rejects(social({ titles: ['1', '2', '3', '4'] }, { cwd: root }), /3 at most/);
  assert.deepEqual((await social({}, { cwd: root })).data, data, 'refused whole');
});
