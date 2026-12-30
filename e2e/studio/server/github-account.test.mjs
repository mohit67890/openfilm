/** Signing in to GitHub from Studio (github-account.mjs), with a stand-in for GitHub's `gh` first on the PATH: the real one is never run. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ghInstaller, githubSignInState, githubToken, signIn, stopSignIn } from '../../../packages/openfilm/studio/server/github-account.mjs';
import { startStudio } from '../../../packages/openfilm/studio/server/server.mjs';

const until = async (is) => { for (const end = Date.now() + 5000; !(await is());) { assert.ok(Date.now() < end, 'waited too long'); await new Promise((done) => setTimeout(done, 20)); } };

test('the code is given, the wait goes on until GitHub says yes, and giving up leaves nothing running', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'of-gh-')), at = (name) => join(dir, name), path = process.env.PATH;
  /* prints as gh 2 does without a terminal: on the error stream, then waits */
  writeFileSync(at('gh'), `#!/bin/sh
case "$1 $2" in
  "--version ") echo "gh version 2";;
  "auth token") [ -f "${at('yes')}" ] && echo key || exit 1;;
  "auth login") echo "$$" >> "${at('runs')}"; echo "token:$GH_TOKEN" >> "${at('keys')}"
    echo "! First copy your one-time code: AB12-CD34" >&2
    echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2
    while [ ! -f "${at('yes')}" ]; do sleep 0.05; done;;
esac
`);
  chmodSync(at('gh'), 0o755);
  process.env.PATH = `${dir}${delimiter}${path}`;
  process.env.GH_TOKEN = 'another';
  t.after(() => { stopSignIn(); process.env.PATH = path; delete process.env.GH_TOKEN; });
  const runs = () => (existsSync(at('runs')) ? readFileSync(at('runs'), 'utf8').trim().split('\n').map(Number) : []);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  const shown = await signIn();
  assert.deepEqual(shown, { code: 'AB12-CD34', url: 'https://github.com/login/device' });
  assert.deepEqual(await signIn(), shown);
  assert.equal(runs().length, 1, 'asked again, it is the same one');
  assert.equal(githubSignInState(), 'waiting');
  stopSignIn();
  assert.equal(githubSignInState(), null);
  await until(() => !alive(runs()[0]));

  await signIn();
  writeFileSync(at('yes'), '');
  await until(() => githubSignInState() === 'done');
  assert.equal(await githubToken(), 'key');
  assert.equal(readFileSync(at('keys'), 'utf8'), 'token:\ntoken:\n', 'a key in the surroundings is not what is signed in with');
});

test('a film asked for while GitHub is not reached: why is told by its code, for Studio to say in the person’s language', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'of-offline-')), before = { ...process.env };
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho key\n');
  chmodSync(join(dir, 'gh'), 0o755);
  Object.assign(process.env, { OPENFILM_HOME: join(dir, 'home'), OPENFILM_LIBRARY: join(dir, 'films'), PATH: `${dir}${delimiter}${process.env.PATH}` });
  /* nothing goes out: a port of this computer where nobody answers */
  const { mock } = t.mock.method(https, 'request', (_, ...o) => http.request('http://127.0.0.1:9', ...o));
  syncBuiltinESMExports();
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  t.after(async () => { await studio.close(); mock.restore(); syncBuiltinESMExports(); process.env = before; });
  const api = async (path, body) => (await fetch(`${studio.origin}/api/projects/fetch${path}`, { headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json();
  let { job } = await api('', { url: 'https://github.com/ana/film' });
  await until(async () => { ({ job } = await api(`/${job.id}`)); return job.state !== 'running'; });
  assert.ok(mock.callCount());
  assert.deepEqual([job.state, job.code], ['failed', 'offline']);
});

test('GitHub’s tool is offered as the file that installs it here, only from GitHub, else as its page', { skip: !['darwin', 'win32'].includes(process.platform) && 'no installer to offer' }, async (t) => {
  const at = 'https://github.com/cli/cli/releases/download/v2.0.0/', arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const right = at + (process.platform === 'darwin' ? 'gh_2.0.0_macOS_universal.pkg' : `gh_2.0.0_windows_${arch}.msi`);
  const says = (...urls) => t.mock.method(globalThis, 'fetch', async () => Response.json({ assets: urls.map((url) => ({ browser_download_url: url })) }));
  says(`${at}gh_2.0.0_linux_amd64.deb`, right.replace('github.com', 'elsewhere.example'), right);
  assert.equal(await ghInstaller(), right);
  says(right.replace('github.com', 'elsewhere.example'));
  assert.equal(await ghInstaller(), 'https://cli.github.com');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.equal(await ghInstaller(), 'https://cli.github.com');
});
