// @ts-check
/**
 * The person's GitHub account on this computer, as GitHub's own `gh` keeps it: its key, and signing in without the
 * Terminal. GitHub shows a page where a short code is typed; `gh` waits for it and keeps the key in the system's store.
 */
import { execFile, spawn } from 'node:child_process';
import { HistoryError } from './history-store.mjs';

/* the desktop app is started without the Terminal's PATH */
const GH = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh'];
/** Where the code is typed: GitHub's own page, whatever `gh` prints. */
const CODE_PAGE = 'https://github.com/login/device';
/** GitHub gives a code at once, or it is not reached. */
const CODE_MS = 20_000;

/** What `gh` answers; null: it is not there, or says no. @param {string} gh @param {string[]} args @returns {Promise<string | null>} */
const said = (gh, args) => new Promise((/** @type {(out: string | null) => void} */ done) => {
  execFile(gh, args, { timeout: 15_000, windowsHide: true }, (e, out) => done(e ? null : out.trim()));
}).catch(() => null);

/** The person's GitHub key; null: not signed in, or no gh. @returns {Promise<string | null>} */
export async function githubToken() {
  for (const gh of GH) {
    const token = await said(gh, ['auth', 'token', '--hostname', 'github.com']);
    if (token) return token;
  }
  return null;
}

/** @type {{ child: import('node:child_process').ChildProcess, code: Promise<string>, state: 'waiting' | 'done' | 'failed' } | null} */
let going = null;

/** Begin signing in, or go on with the one begun: → the code, and the page it is typed on. @returns {Promise<{ code: string, url: string }>} */
export async function signIn() {
  if (going?.state !== 'waiting') {
    let gh = null;
    for (const at of GH) if (await said(at, ['--version'])) { gh = at; break; }
    if (!gh) throw new HistoryError('GitHub\'s own gh is not on this computer', 404, 'no-gh');
    /* a key in the surroundings would be used in place of the one signed in with */
    const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...env } = process.env;
    const child = spawn(gh, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--skip-ssh-key'], {
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
    });
    const stop = () => { child.kill(); };
    process.once('exit', stop);
    const code = new Promise((/** @type {(code: string) => void} */ done, fail) => {
      const no = () => fail(new HistoryError('GitHub cannot be reached', 503, 'offline'));
      const late = setTimeout(() => { child.kill(); no(); }, CODE_MS);
      let text = '';
      child.stderr?.setEncoding('utf8').on('data', (/** @type {string} */ part) => {
        text = (text + part).slice(-4000);
        const found = /\b([0-9A-Z]{4}-[0-9A-Z]{4})\b/.exec(text);
        if (found) { clearTimeout(late); done(found[1]); }
      });
      child.once('error', no);
      child.once('close', () => { clearTimeout(late); no(); });
    });
    /** @type {NonNullable<typeof going>} */
    const mine = { child, code, state: 'waiting' };
    child.once('close', (status) => { process.off('exit', stop); mine.state = status === 0 ? 'done' : 'failed'; });
    child.once('error', () => { mine.state = 'failed'; });
    going = mine;
  }
  return { code: await /** @type {NonNullable<typeof going>} */ (going).code, url: CODE_PAGE };
}

/** How the last sign-in begun here is: null: none was. */
export const githubSignInState = () => going?.state ?? null;

/** The sign-in under way given up. */
export function stopSignIn() {
  going?.child.kill();
  going = null;
}
