// Ships origin/main, never this checkout: a clean copy of it in a temporary worktree runs its own copy of this script
// with --here. That proves the deploy arrived: tests, then a fresh build, then the deploy, then a look at the live site.
// If the live site isn't serving this very build within a minute, the version before it goes back, but only while
// the live version is the one this run made.
// Usage: npm run deploy (package.json passes the paths to check besides the home page: a file in dist/ has to be served
// byte for byte, anything else has to answer with JSON).
// The arcade and its games share this file. Its test is tests/deploy.test.ts in the arcade repo.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// No stdin, so wrangler never stops to ask: it takes the default answer to its own prompts.
const run = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] }).status === 0;
const fail = (why: string): never => { console.error(`\n${why}`); process.exit(1); };
if (!process.argv.includes('--here')) {
  if (!run('git', 'fetch', '-q', 'origin', 'main')) fail('git could not fetch origin/main, which is what a deploy ships. Nothing was deployed.');
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  if (git('status', '--porcelain') || git('rev-list', 'origin/main..HEAD')) console.warn('Note: this checkout has uncommitted or unpushed work, which is not in this deploy. It ships origin/main.');
  const dir = mkdtempSync(join(tmpdir(), 'deploy-'));
  const there = (...args: string[]) => spawnSync('npm', args, { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] }).status === 0;
  process.on('SIGINT', () => undefined); // Ctrl-C stops the step that is running; this one stays to clean up
  const ok = run('git', 'worktree', 'add', '-q', '--detach', dir, 'origin/main') && there('ci', '--ignore-scripts', '--no-audit', '--no-fund') && there('run', 'deploy', '--', '--here');
  run('git', 'worktree', 'remove', '--force', dir);
  process.exit(ok ? 0 : 1);
}

const wrangler = (...args: string[]) => {
  try { return JSON.parse(execFileSync('npx', ['wrangler', ...args, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })); } catch { return undefined; }
};
/** What has been live, newest first: version ids, with undefined for a split between versions. Empty if Cloudflare can't say. */
const history = (): (string | undefined)[] => (wrangler('deployments', 'list') ?? [])
  .sort((a: { created_on: string }, b: { created_on: string }) => b.created_on.localeCompare(a.created_on))
  .map((d: { versions: { version_id: string; percentage: number }[] }) => d.versions.find((v) => v.percentage === 100)?.version_id);

const host = /"pattern":\s*"([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))![1];
const commit = execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' }).trim();
const id = `${commit} ${new Date().toISOString()}`; // names this deploy, on the site and as the version's message at Cloudflare

/** What is wrong with one path on the live site, or undefined. */
async function wrong(path: string): Promise<string | undefined> {
  const res = await fetch(`https://${host}${path}?v=${Date.now()}`, { signal: AbortSignal.timeout(10_000) });
  const body = await res.text();
  if (!res.ok) return `${path} answered ${res.status}`;
  const file = path === '/' ? 'dist/index.html' : `dist${path}`;
  if (!existsSync(file)) {
    try { JSON.parse(body); return; } catch { return `${path} did not answer with JSON`; }
  }
  const built = readFileSync(file, 'utf8');
  // Cloudflare can add a script of its own to a page, so a page is compared by the scripts it was built with.
  const same = file.endsWith('.html') ? built.match(/<script\b[\s\S]*?<\/script>/g)!.every((s) => body.includes(s)) : body === built;
  return same ? undefined : `${path} is not the one just built`;
}
async function smoke(): Promise<string | undefined> {
  let why: string | undefined;
  for (let i = 0; i < 12; i++) {
    if (i) await new Promise((r) => setTimeout(r, 5000));
    try {
      why = undefined;
      for (const path of ['/build.txt', '/', ...process.argv.slice(2).filter((a) => a !== '--here')]) if ((why = await wrong(path))) break;
    } catch (e) { why = `${host} could not be reached (${e})`; }
    if (!why) return;
  }
  return why;
}

if (!run('npm', 'test')) fail('The tests failed, so nothing was deployed.');
if (!run('npm', 'run', 'build')) fail('The build failed, so nothing was deployed.');
writeFileSync('dist/build.txt', id);
if (!history().length) fail('Cloudflare did not list the earlier deploys, so there would be nothing to roll back to. Nothing was deployed. Check `npx wrangler whoami`.');
await fetch(`https://${host}`, { signal: AbortSignal.timeout(10_000) }).catch((e) => fail(`This machine can't reach https://${host} (${e}), so it couldn't check a deploy. Nothing was deployed.`));

const why = run('npx', 'wrangler', 'deploy', '--message', id) ? await smoke() : 'wrangler deploy failed';
if (!why) {
  console.log(`\nLive and checked: https://${host} serves ${id}`);
  process.exit(0);
}
const [now, ...past] = history();
if (!now || wrangler('versions', 'view', now)?.annotations?.['workers/message'] !== id) fail(`${why}. Nothing was rolled back, because the live version (${now ?? 'unknown'}) isn't known to be this deploy. Check https://${host}.`);
const back = past.find((v) => v && v !== now);
if (back && run('npx', 'wrangler', 'rollback', back, '--message', 'The deploy failed its live check')) fail(`${why}. Rolled back to ${back}, which was live before. Fix it and deploy again.`);
fail(`${why}, and the rollback failed as well, so https://${host} still serves the broken build. Cloudflare refuses to roll back past a Durable Object migration; if that is why, fix the fault and run npm run deploy again.`);
