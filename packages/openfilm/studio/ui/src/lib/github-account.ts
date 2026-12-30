/** Signing in to GitHub from Studio (studio/server/github-account.mjs): a code to type on GitHub's page, then a wait. */
type Answer<T> = { ok: true; body: T } | { ok: false; code: string | null };

async function ask<T>(method: 'GET' | 'POST' | 'DELETE'): Promise<Answer<T>> {
  try {
    const res = await fetch('/api/github/sign-in', { method });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    return res.ok ? { ok: true, body: body as T } : { ok: false, code: typeof body.code === 'string' ? body.code : null };
  } catch { return { ok: false, code: null }; }
}

export const githubSignIn = {
  begin: () => ask<{ code: string; url: string }>('POST'),
  state: () => ask<{ state: 'waiting' | 'done' | 'failed' | null }>('GET'),
  stop: () => ask<object>('DELETE'),
};
/** Where GitHub's `gh`, which keeps the sign-in, is got: an installer for each system. */
export const GH_DOWNLOAD = 'https://cli.github.com';
