// Compiles crates/creator-web and crates/romanize-web to WebAssembly for the
// website's TTML Creator and writes the bindings into frontend/creator-web.
// The output is committed so the web build needs no Rust toolchain; rerun
// after changing src/lyric_parse.rs, src/pcm_dsp.rs, src/beat.rs,
// crates/lyric-romanize or either crate.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (command, args) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" });

function build(crate, folder, compress) {
  const name = crate.replace("-", "_");
  const out = join(root, "frontend", "creator-web", folder);
  run("cargo", [
    "build",
    "--locked",
    "--profile",
    "wasm",
    "-p",
    crate,
    "--target",
    "wasm32-unknown-unknown",
  ]);
  const staging = mkdtempSync(join(tmpdir(), `${crate}-`));
  try {
    run("wasm-bindgen", [
      join(root, "target", "wasm32-unknown-unknown", "wasm", `${name}.wasm`),
      "--target",
      "web",
      "--omit-default-module-path",
      "--out-dir",
      staging,
    ]);
    for (const file of [`${name}.js`, `${name}.d.ts`])
      copyFileSync(join(staging, file), join(out, file));
    const wasm = join(staging, `${name}_bg.wasm`);
    if (compress)
      writeFileSync(
        join(out, `${name}_bg.wasm.gz`),
        gzipSync(readFileSync(wasm), { level: constants.Z_BEST_COMPRESSION }),
      );
    else copyFileSync(wasm, join(out, `${name}_bg.wasm`));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

build("creator-web", "engine", false);
// Japanese's dictionary makes this one about 58 MB, over Cloudflare's 25 MiB
// for one file; gzipped it is about 14 MB, and the browser unpacks it.
build("romanize-web", "romanize", true);
