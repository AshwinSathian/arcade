// scripts/deploy.ts, with stand-ins for npm, npx (wrangler) and the live site. Nothing here touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = new URL("../scripts/deploy.ts", import.meta.url).pathname;

/** Runs a deploy. `site` is the body of a function (path, dist) that returns [status, body] for the live site. */
function deploy(site: string, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "wrangler.jsonc"), '{ "routes": [{ "pattern": "site.test", "custom_domain": true }] }');
  writeFileSync(join(dir, "dist/index.html"), "stale");
  writeFileSync(join(dir, "live"), "older\nold\n"); // every version that went live, oldest first; its message is in m-<version>
  const bin = (name: string, body: string) => { writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}`); chmodSync(join(dir, "bin", name), 0o755); };
  bin("git", "echo abc123");
  bin("npm", `echo "npm $*" >> log
[ "$*" = "$FAIL" ] && exit 1
[ "$*" = "run build" ] && { echo '<p><script src="/app.js"></script></p>' > dist/index.html; echo pass > dist/pass.js; }
exit 0`);
  bin("npx", `echo "$*" >> log
case "$2" in
  deployments) [ "$FAIL" = list ] && exit 1
    awk 'BEGIN { printf "[" } { printf "%s{\\"created_on\\":\\"%03d\\",\\"versions\\":[{\\"version_id\\":\\"%s\\",\\"percentage\\":100}]}", (NR > 1 ? "," : ""), NR, $1 } END { print "]" }' live ;;
  versions) [ "$FAIL" = view ] && exit 1; echo "{\\"annotations\\":{\\"workers/message\\":\\"$(cat "m-$4" 2>/dev/null)\\"}}" ;;
  deploy) [ -n "$EARLY" ] && echo theirs >> live; [ "$FAIL" = deploy ] && exit 1
    echo new >> live; echo "$4" > m-new; [ "$FAIL" = triggers ] && exit 1 ;;
  rollback) [ "$FAIL" = rollback ] && exit 1; echo "$3" >> live ;;
esac
exit 0`);
  writeFileSync(join(dir, "fake.mjs"), `import { appendFileSync, existsSync, readFileSync } from "node:fs";
globalThis.setTimeout = (f) => setImmediate(f);
const site = (path, dist) => { ${site} };
globalThis.fetch = async (url) => {
  if (!existsSync("m-new")) { if (process.env.OFFLINE) throw new Error("no route"); return new Response(""); }
  const [status, body] = site(new URL(url).pathname, (f) => readFileSync("dist/" + f, "utf8"));
  if (process.env.LATE && !readFileSync("live", "utf8").includes("theirs")) appendFileSync("live", "theirs\\n");
  return new Response(body, { status });
};`);
  const r = spawnSync(process.execPath, ["--import", join(dir, "fake.mjs"), script, "/pass.js", "/api/rooms", "--here"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, ...env },
  });
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
  return { code: r.status, out: r.stdout + r.stderr, log: read("log"), live: read("live").trim().split("\n").at(-1) };
}
const good = `if (path === "/api/rooms") return [200, "{}"]; if (path === "/") return [200, dist("index.html").replace("</p>", "<script>added at the edge</script></p>")]; return [200, dist(path.slice(1))];`;

test("tests, build and deploy in that order, then the live site is checked", () => {
  const r = deploy(good);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.log.replace(/abc123 .*/, "<id>").split("\n").slice(0, 4), ["npm test", "npm run build", "wrangler deployments list --json", "wrangler deploy --message <id>"]);
  assert.equal(r.live, "new");
});

for (const step of ["test", "run build", "list", "deploy"]) test(`nothing goes live when this step fails: ${step}`, () => {
  const r = deploy(good, { FAIL: step });
  assert.equal(r.code, 1);
  assert.equal(r.live, "old");
  assert.doesNotMatch(r.log, /rollback/);
});

const broken: Record<string, string> = {
  "the last build is still served": `return [200, path === "/build.txt" ? "an older build" : dist("index.html")];`,
  "the page answers with an error": `if (path === "/") return [500, ""]; ${good}`,
  "the page lost its script": `if (path === "/") return [200, "<p></p>"]; ${good}`,
  "a checked file is different": `if (path === "/pass.js") return [200, "other"]; ${good}`,
  "the API answers with the app's page": `if (path === "/api/rooms") return [200, dist("index.html")]; ${good}`,
  "the site can't be reached": `throw new Error("no route");`,
};
for (const [what, site] of Object.entries(broken)) test(`rolls back when ${what}`, () => {
  const r = deploy(site);
  assert.equal(r.code, 1);
  assert.match(r.log, /wrangler rollback old /);
  assert.equal(r.live, "old");
});

test("rolls back when wrangler fails after the new version went live", () => {
  const r = deploy(good, { FAIL: "triggers" });
  assert.equal(r.code, 1);
  assert.equal(r.live, "old");
});

test("leaves a deploy that landed after ours alone", () => {
  const r = deploy(broken["the page answers with an error"], { LATE: "1" });
  assert.equal(r.code, 1);
  assert.equal(r.live, "theirs");
  assert.match(r.out, /live version \(theirs\) isn't known to be this deploy/);
});

test("our deploy fails while another one lands: that one stays", () => {
  const r = deploy(good, { EARLY: "1", FAIL: "deploy" });
  assert.equal(r.code, 1);
  assert.equal(r.live, "theirs");
  assert.doesNotMatch(r.log, /rollback/);
});

test("a deploy that landed just before ours is what a rollback returns to", () => {
  const r = deploy(broken["the page answers with an error"], { EARLY: "1" });
  assert.equal(r.code, 1);
  assert.equal(r.live, "theirs");
  assert.match(r.log, /wrangler rollback theirs /);
});

test("no rollback when Cloudflare can't say whose version is live", () => {
  const r = deploy(broken["the page answers with an error"], { FAIL: "view" });
  assert.equal(r.code, 1);
  assert.equal(r.live, "new");
  assert.doesNotMatch(r.log, /rollback/);
});

test("nothing goes live from a machine that can't reach the site", () => {
  const r = deploy(good, { OFFLINE: "1" });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.log, /wrangler deploy /);
});

/** Runs what the caller runs, without --here, and returns the commands with the temporary folder as <dir>. */
function ship(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ship-")), log = join(dir, "log");
  for (const [name, body] of [
    ["git", `echo "git $*" >> "$LOG"; case "$1" in status) printf "$DIRTY" ;; rev-list) printf "$UNPUSHED" ;; esac; [ "$1" != "$FAIL" ]`],
    ["npm", `echo "npm $* in $(pwd -P)" >> "$LOG"; [ "$1" != "$FAIL" ]`],
  ]) writeFileSync(join(dir, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, LOG: log, DIRTY: "", UNPUSHED: "", FAIL: "", ...env } });
  return { code: r.status, out: r.stdout + r.stderr, log: readFileSync(log, "utf8").replace(/\S*\/deploy-\w+/g, "<dir>").trim().split("\n") };
}
const steps = [
  "git fetch -q origin main", "git status --porcelain", "git rev-list origin/main..HEAD",
  "git worktree add -q --detach <dir> origin/main", "npm ci --ignore-scripts --no-audit --no-fund in <dir>", "npm run deploy -- --here in <dir>",
  "git worktree remove --force <dir>",
];

test("ships a clean copy of origin/main and removes it afterwards", () => {
  const r = ship();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.log, steps);
  assert.doesNotMatch(r.out, /Note/);
});

for (const work of ["DIRTY", "UNPUSHED"]) test(`says that this checkout's own work is not shipped: ${work}`, () => {
  const r = ship({ [work]: "x" });
  assert.equal(r.code, 0);
  assert.match(r.out, /not in this deploy/);
});

test("a failed deploy fails here too, after the clean-up", () => {
  const r = ship({ FAIL: "run" });
  assert.equal(r.code, 1);
  assert.deepEqual(r.log, steps);
});

test("no deploy when origin/main can't be fetched or its packages can't be installed", () => {
  for (const FAIL of ["fetch", "ci"]) {
    const r = ship({ FAIL });
    assert.equal(r.code, 1);
    assert.ok(!r.log.some((l) => l.includes("run deploy")), r.log.join("\n"));
  }
});
