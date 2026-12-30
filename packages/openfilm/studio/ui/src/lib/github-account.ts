/** Signing in to GitHub from Studio (studio/server/github-account.mjs): a code to type on GitHub's page, then a wait. */
type Answer<T> = { ok: true; body: T } | { ok: false; code: string | null };

async function ask<T>(method: 'GET' | 'POST' | 'DELETE', what = 'sign-in'): Promise<Answer<T>> {
  try {
    const res = await fetch(`/api/github/${what}`, { method });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    return res.ok ? { ok: true, body: body as T } : { ok: false, code: typeof body.code === 'string' ? body.code : null };
  } catch { return { ok: false, code: null }; }
}

export const githubSignIn = {
  begin: () => ask<{ code: string; url: string }>('POST'),
  state: () => ask<{ state: 'waiting' | 'done' | 'failed' | null }>('GET'),
  stop: () => ask<object>('DELETE'),
  /** Where GitHub's `gh`, which keeps the sign-in, is downloaded for this computer. */
  installer: async () => { const r = await ask<{ url: string }>('GET', 'installer'); return r.ok ? r.body.url : 'https://cli.github.com'; },
};

/** The system's own window that installs git, opened; or the page it is got from. */
export async function installGit() {
  const r = await ask<{ url: string }>('POST', 'git');
  if (r.ok && r.body.url) window.open(r.body.url, '_blank', 'noopener');
}
