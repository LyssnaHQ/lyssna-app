import { createServer } from "node:net";
import { availableParallelism } from "node:os";
import { defineConfig } from "@playwright/test";

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No free port for the browser tests")),
      );
    });
  });
}

// Every run serves its own checkout on its own port, so two checkouts tested at
// once can't load each other's code. Workers load this file too and inherit the
// port from the main process.
const port = (process.env.LYSSNA_TEST_PORT ??= String(await freePort()));
const url = `http://127.0.0.1:${port}`;

// Chromium takes "Transparency effects" from Windows, which would hide the blur
// and glass that tests check where that setting is off.
export const SOFTWARE_CHROMIUM_ARGS =
  process.platform === "win32"
    ? ["--blink-settings=prefersReducedTransparency=false"]
    : [];

// Painted by the CPU, one playing lyrics page keeps 11 cores busy with its
// ambience shader. Use the graphics card on Windows PCs, except to decode video,
// which pages can't read back into a canvas. CI has no card.
const chromiumArgs =
  process.platform === "win32" && !process.env.CI
    ? [
        ...SOFTWARE_CHROMIUM_ARGS,
        "--enable-gpu",
        "--disable-accelerated-video-decode",
        "--disable-accelerated-video-encode",
      ]
    : SOFTWARE_CHROMIUM_ARGS;

// 12 workers on 32 threads. That leaves a third of the CPU for other work.
const LOCAL_WORKERS = Math.max(1, Math.floor(availableParallelism() * 0.375));

export default defineConfig({
  testDir: "tests/frontend",
  // Nearly every test is in client.spec.ts, which would otherwise run in order
  // in one worker.
  fullyParallel: true,
  workers: process.env.CI ? undefined : LOCAL_WORKERS,
  use: {
    baseURL: url,
    viewport: { width: 1600, height: 1000 },
    launchOptions: { args: chromiumArgs },
  },
  webServer: {
    command: `node scripts/serve-browser-tests.mjs ${port}`,
    url,
    reuseExistingServer: false,
  },
});
