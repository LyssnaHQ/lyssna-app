import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// node scripts/plugin-check.mjs                 list app commits the plugin still needs
// node scripts/plugin-check.mjs --hook <file>   commit-msg hook: require a "Plugin:" line
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHARED = /^(frontend\/(?!demo\/)|crates\/lyric-(engine|romanize)\/)/;
const ANSWER = /^Plugin: (yes|not needed - \S.*)$/m;

const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const shared = files => files.split("\n").filter(file => SHARED.test(file));

function hook(file) {
  const message = readFileSync(file, "utf8").replace(/\r/g, "");
  if (/^(Merge |Revert "|fixup! |squash! )/.test(message) || ANSWER.test(message)) return;
  const files = shared(git(process.cwd(), "diff", "--cached", "--name-only"));
  if (!files.length) return;
  console.error(`This commit touches code the plugin may share:
  ${files.slice(0, 8).join("\n  ")}
Check lyssna-lyrics, then add one line to the commit message:
  Plugin: yes                    it applies; port it to the lyssna-app branch
  Plugin: not needed - <reason>  desktop only, or the plugin already has it`);
  process.exit(1);
}

function list() {
  const plugin = resolve(root, process.argv[2] ?? "../lyssna-lyrics");
  git(plugin, "fetch", "--quiet", "origin");
  const ported = [
    ...git(plugin, "log", "--format=%B", "origin/lyssna-app", "origin/master").matchAll(/^App: ([0-9a-f]{7,40})\s*$/gm),
  ].map(match => match[1]);

  const start = git(root, "log", "--diff-filter=A", "--format=%H", "--", "scripts/plugin-check.mjs").trim().split("\n").pop();
  const commits = git(root, "log", "--no-merges", "--name-only", "--format=%x00%H%x01%s%x01%B%x01", `${start}..HEAD`);
  const waiting = [];
  const unchecked = [];
  for (const entry of commits.split("\0").slice(1)) {
    const [sha, subject, body, files] = entry.split("\x01");
    const answer = body.replace(/\r/g, "").match(ANSWER)?.[1];
    const line = `  ${sha.slice(0, 8)} ${subject}`;
    if (answer === "yes") {
      if (!ported.some(prefix => sha.startsWith(prefix))) waiting.push(line);
    } else if (!answer && shared(files).length) unchecked.push(line);
  }
  if (waiting.length) console.log(`Not yet pushed to lyssna-app:\n${waiting.join("\n")}`);
  if (unchecked.length) console.log(`Never checked against the plugin:\n${unchecked.join("\n")}`);
  if (!waiting.length && !unchecked.length) console.log("Plugin is up to date with checked app changes.");
  process.exitCode = waiting.length || unchecked.length ? 1 : 0;
}

if (process.argv[2] === "--hook") hook(process.argv[3]);
else list();
