import { readFileSync } from 'node:fs';

const repo = 'wyf-1116/codex-workspace-bridge';
const installed = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export function selectRelease(release, current = installed) {
  const match = /^v(\d{1,8})\.(\d{1,8})\.(\d{1,8})$/.exec(release.tag_name);
  if (!match || release.draft !== false || release.prerelease !== false ||
      !/^[0-9a-f]{40}$/.test(release.target_commitish)) throw new Error('Invalid stable release');
  const latest = match.slice(1).join('.');
  const before = current.split('.').map(Number);
  const delta = latest.split('.').map((n, i) => Number(n) - before[i]).find(n => n !== 0);
  return {current, latest, commit: delta > 0 ? release.target_commitish : null};
}

// Only check a public, fixed repository. No workspace data or credentials leave the host.
export function releaseChecker(request = globalThis.fetch, now = Date.now) {
  let pending;
  let cached;
  let expires = 0;
  return async () => {
    if (now() < expires) return cached;
    if (!pending) {
      pending = (async () => {
        try {
          const response = await request('https://api.github.com/repos/' + repo + '/releases/latest', {
            redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: {'User-Agent':'codex-workspace-bridge', Accept:'application/vnd.github+json'},
          });
          if (!response.ok) throw new Error('GitHub unavailable');
          cached = selectRelease(await response.json());
          expires = now() + 15 * 60_000;
        } catch {
          cached = { current: installed, latest: null, commit: null };
          expires = now() + 30_000;
        }
        return cached;
      })().finally(() => { pending = null; });
    }
    return pending;
  };
}
