// Bundles the frontend once and serves it from memory for the browser tests.
// `vite dev` sends every module separately, so each page load made hundreds of
// requests.
import { createServer } from "node:http";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

// The tests expect what `vite dev` serves: React's development build,
// StrictMode's second mount and `import.meta.env.DEV`.
process.env.NODE_ENV = "development";
const { build } = await import("vite");

const port = Number(process.argv[2]);
const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));

// React's development build captures a stack trace for the first 10,000 elements
// created each second, to name the owner in its warnings. That took most of the
// page's CPU time. Past the limit React uses a shared placeholder; do so from
// the start. Warnings lose the owner's stack and nothing else changes.
const ownerStacks =
  /1e4 > (ReactSharedInternals\.recentlyCreatedOwnerStacks)\+\+/g;
let ownerStacksFound = false;
const withoutOwnerStacks = {
  name: "without-react-owner-stacks",
  transform: {
    filter: { id: /[\\/]node_modules[\\/]react[\\/]/, code: ownerStacks },
    handler(code) {
      ownerStacksFound = true;
      return { code: code.replace(ownerStacks, "0 > $1"), map: null };
    },
  },
};

const { output } = await build({
  configFile: path("vite.config.ts"),
  mode: "development",
  logLevel: "warn",
  plugins: [withoutOwnerStacks],
  build: {
    write: false,
    minify: false,
    // `vite dev` never inlines files as data URLs.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: Infinity,
    rolldownOptions: {
      // A test imports /review-editor.ts to publish to the app's own copy.
      input: [path("frontend/review-editor.ts")],
      preserveEntrySignatures: "strict",
    },
  },
});

if (!ownerStacksFound)
  throw new Error(
    "React's owner stack limit has changed. Update serve-browser-tests.mjs.",
  );

const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
const files = new Map();
for (const file of output) {
  const entry = {
    body: Buffer.from(file.type === "chunk" ? file.code : file.source),
    type: types[extname(file.fileName)] ?? "application/octet-stream",
  };
  files.set(`/${file.fileName}`, entry);
  if (file.type === "chunk" && file.isEntry && file.name === "review-editor")
    files.set("/review-editor.ts", {
      // Importing the chunk by its own URL keeps it the same module instance.
      body: Buffer.from(`export * from "/${file.fileName}";`),
      type: types[".js"],
    });
}
files.set("/", files.get("/index.html"));

createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  const file = files.get(pathname);
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, {
      "content-type": file.type,
      "content-length": file.body.length,
      "cache-control": "no-cache",
    })
    .end(file.body);
}).listen(port, "127.0.0.1", () =>
  console.log(`Browser test bundle at http://127.0.0.1:${port}`),
);
