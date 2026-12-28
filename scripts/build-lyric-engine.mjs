// Compiles crates/lyric-engine to WebAssembly and writes the bindings into
// frontend/lyric-engine. The output is committed so web builds and tests need
// no Rust toolchain; rerun after changing the crate.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "frontend", "lyric-engine");
const run = (command, args) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" });

run("cargo", [
  "build",
  "--locked",
  "--profile",
  "wasm",
  "-p",
  "lyric-engine",
  "--target",
  "wasm32-unknown-unknown",
]);
const staging = mkdtempSync(join(tmpdir(), "lyric-engine-"));
try {
  run("wasm-bindgen", [
    join(
      root,
      "target",
      "wasm32-unknown-unknown",
      "wasm",
      "lyric_engine.wasm",
    ),
    "--target",
    "web",
    "--weak-refs",
    "--omit-default-module-path",
    "--out-dir",
    staging,
  ]);
  const wasmPath = join(staging, "lyric_engine_bg.wasm");
  try {
    run("wasm-opt", ["-Oz", "--enable-bulk-memory", "--enable-sign-ext", wasmPath, "-o", wasmPath]);
  } catch {
    // Optional: wasm-opt may not be installed on every machine.
  }
  writeFileSync(
    join(out, "lyric_engine.js"),
    readFileSync(join(staging, "lyric_engine.js")),
  );
  writeFileSync(
    join(out, "lyric_engine.d.ts"),
    readFileSync(join(staging, "lyric_engine.d.ts")),
  );
  const bytes = readFileSync(wasmPath);
  writeFileSync(join(out, "lyric_engine_bg.wasm"), bytes);
  rmSync(join(out, "wasm.ts"), { force: true });
  console.log(`lyric engine: ${bytes.length} bytes of WebAssembly`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
