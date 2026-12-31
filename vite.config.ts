import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);

export default defineConfig({
  root: "frontend",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __LYSSNA_WEB__: "false",
    __APP_PLATFORM__: JSON.stringify(
      process.env.TAURI_ENV_PLATFORM ?? process.platform,
    ),
  },
  plugins: [
    react(),
    {
      name: "bundled-library-notices",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "THIRD_PARTY_NOTICES.txt",
          source:
            readFileSync(
              new URL("./THIRD_PARTY_NOTICES.md", import.meta.url),
              "utf8",
            ) +
            "\n\n## Lyssna\n\nSource: https://github.com/LyssLabs/lyssna-app\n\n" +
            readFileSync(new URL("./LICENSE", import.meta.url), "utf8"),
        });
      },
    },
  ],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/target/**"] },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: ["chrome110", "safari15"],
    rolldownOptions: {
      input: ["index.html", "site-sheet.html"].map((page) =>
        fileURLToPath(new URL(`./frontend/${page}`, import.meta.url)),
      ),
      output: {
        codeSplitting: {
          groups: [
            // Chunks of their own would load in an order that breaks the
            // cascade frontend/all-styles.ts sets.
            {
              name: "app-styles",
              test: /[\\/]frontend[\\/](?!site-sheet)[^\\/]+\.css$/,
            },
            {
              name: "react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
  test: { include: ["**/*.test.ts"] },
});
