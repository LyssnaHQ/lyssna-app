import assert from "node:assert/strict";
import { generateKeyPairSync, sign, timingSafeEqual } from "node:crypto";
import { test } from "node:test";
import worker from "../src/index.js";

Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b)) });

function setup() {
  const objects = new Map();
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  const metadata = (entry) => ({ size: entry.bytes.length, httpEtag: '"etag"', writeHttpMetadata(headers) { headers.set("Content-Type", entry.type); } });
  const env = {
    PUBLISH_TOKEN: "test-publisher-token",
    UPDATE_PUBLIC_KEY: publicKey,
    RELEASES: {
      async head(key) { const entry = objects.get(key); return entry ? metadata(entry) : null; },
      async get(key) { const entry = objects.get(key); return entry ? { ...metadata(entry), body: new Response(entry.bytes).body } : null; },
      async put(key, value, options) {
        if (options?.onlyIf && objects.has(key)) return null;
        const bytes = new Uint8Array(await new Response(value).arrayBuffer());
        objects.set(key, { bytes, type: options.httpMetadata.contentType });
        return metadata(objects.get(key));
      },
    },
  };
  const request = (path, options) => worker.fetch(new Request(`https://updates.example.com/${path}`, options), env);
  const put = (key, body, token = env.PUBLISH_TOKEN) => request(`publish/${key}`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Length": String(new TextEncoder().encode(body).length) }, body });
  const envelope = (manifest) => { const payload = Buffer.from(JSON.stringify(manifest)); return JSON.stringify({ payload: payload.toString("base64"), signature: sign(null, payload, keys.privateKey).toString("base64") }); };
  return { objects, request, put, envelope, env };
}

test("public service restricts paths and methods", async () => {
  const { request } = setup();
  assert.equal((await request("health")).status, 200);
  assert.equal((await request("other-private-file")).status, 404);
  assert.equal((await request("channels/stable/windows-x86_64.json")).status, 404);
  assert.equal((await request("channels/stable/windows-x86_64.json", { method: "DELETE" })).status, 405);
});

test("release uploads require authorization and cannot overwrite versioned binaries", async () => {
  const { request, put } = setup();
  const artifact = "releases/0.2.0/windows-x86_64/spotiflex.exe";
  assert.equal((await put(artifact, "binary", "wrong-token")).status, 401);
  assert.equal((await put(artifact, "binary")).status, 201);
  assert.equal((await put(artifact, "different")).status, 409);
  const response = await request(artifact);
  assert.equal(await response.text(), "binary");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal((await request(artifact, { headers: { "If-None-Match": '"etag"' } })).status, 304);
});

test("only a signed manifest with an uploaded artifact can activate the channel", async () => {
  const { put, request, envelope } = setup();
  const artifact = "releases/0.2.0/windows-x86_64/spotiflex.exe";
  const channel = "channels/stable/windows-x86_64.json";
  const release = { version: "0.2.0", target: "windows-x86_64", artifact, size: 6, sha256: "a".repeat(64), notes: "Test release" };
  const signed = envelope(release);
  assert.equal((await put(channel, signed)).status, 409);
  await put(artifact, "binary");
  const tampered = JSON.parse(signed);
  tampered.payload = Buffer.from("tampered").toString("base64");
  assert.equal((await put(channel, JSON.stringify(tampered))).status, 400);
  assert.equal((await put(channel, signed)).status, 201);
  const response = await request(channel);
  assert.equal(await response.text(), signed);
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
});

test("each channel only activates its own executable name", async () => {
  const { put, envelope } = setup();
  const lyssna = "releases/0.3.1/windows-x86_64/lyssna.exe";
  const legacy = "releases/0.3.1/windows-x86_64/spotiflex.exe";
  await put(lyssna, "binary");
  await put(legacy, "binary");
  const release = (artifact) => envelope({ version: "0.3.1", target: "windows-x86_64", artifact, size: 6, sha256: "a".repeat(64), notes: "Test release" });
  assert.equal((await put("channels/stable/lyssna-windows-x86_64.json", release(legacy))).status, 400);
  assert.equal((await put("channels/stable/windows-x86_64.json", release(lyssna))).status, 400);
  assert.equal((await put("channels/stable/lyssna-windows-x86_64.json", release(lyssna))).status, 201);
  assert.equal((await put("channels/stable/windows-x86_64.json", release(legacy))).status, 201);
});

test("fixed links always download the current stable release", async () => {
  const { put, request, envelope } = setup();
  const channel = "channels/stable/lyssna-windows-x86_64.json";
  const release = (version, bytes) => envelope({ version, target: "windows-x86_64", artifact: `releases/${version}/windows-x86_64/lyssna.exe`, size: bytes.length, sha256: "a".repeat(64), notes: "Test release" });
  assert.equal((await request("latest/lyssna.exe")).status, 404);
  await put("releases/0.4.0/windows-x86_64/lyssna.exe", "first");
  await put(channel, release("0.4.0", "first"));
  for (const [path, name] of [
    ["latest/lyssna_setup.exe", "lyssna_setup.exe"],
    ["lyssna_setup.exe", "lyssna_setup.exe"],
    ["latest/lyssna.exe", "lyssna_setup.exe"],
    ["lyssna.exe", "lyssna_setup.exe"],
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "first");
    assert.equal(response.headers.get("Content-Disposition"), `attachment; filename="${name}"`);
    assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
    assert.equal(response.headers.get("X-Lyssna-Version"), "0.4.0");
  }
  await put("releases/0.5.0/windows-x86_64/lyssna.exe", "second");
  await put(channel, release("0.5.0", "second"));
  assert.equal(await (await request("latest/lyssna.exe")).text(), "second");
  assert.equal((await request("latest/lyssna.exe", { method: "HEAD" })).headers.get("Content-Length"), "6");
  assert.equal((await request("latest/lyssna.exe", { method: "PUT" })).status, 405);
  assert.equal((await request("latest/other.exe")).status, 404);
});

test("macOS releases use their own channel and fixed link", async () => {
  const { put, request, envelope } = setup();
  const channel = "channels/stable/lyssna-macos-universal.json";
  const zip = "releases/0.6.0/macos-universal/Lyssna.app.zip";
  const release = (artifact, target = "macos-universal") => envelope({ version: "0.6.0", target, artifact, size: 3, sha256: "a".repeat(64), notes: "" });
  assert.equal((await request("latest/Lyssna-macOS.zip")).status, 404);
  assert.equal((await put(zip, "mac")).status, 201);
  assert.equal((await put("releases/0.6.0/macos-universal/other.zip", "mac")).status, 404);
  assert.equal((await put(channel, release(zip, "windows-x86_64"))).status, 400);
  assert.equal((await put(channel, release("releases/0.6.0/windows-x86_64/lyssna.exe"))).status, 400);
  assert.equal((await put("channels/stable/lyssna-windows-x86_64.json", release(zip))).status, 400);
  assert.equal((await put(channel, release(zip))).status, 201);
  for (const path of ["latest/Lyssna-macOS.zip", "Lyssna-macOS.zip"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "mac");
    assert.equal(response.headers.get("Content-Type"), "application/zip");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="Lyssna-macOS.zip"');
    assert.equal(response.headers.get("X-Lyssna-Version"), "0.6.0");
  }
  // Windows downloads stay on the Windows channel.
  assert.equal((await request("latest/lyssna_setup.exe")).status, 404);
});

test("Linux releases use their own AppImage, deb and tarball channels and fixed links", async () => {
  const { put, request, envelope } = setup();
  const appImageChannel = "channels/stable/lyssna-linux-x86_64.json";
  const debChannel = "channels/stable/lyssna-linux-x86_64-deb.json";
  const tarChannel = "channels/stable/lyssna-linux-x86_64-tar.json";
  const appImage = "releases/0.10.0/linux-x86_64/Lyssna.AppImage";
  const deb = "releases/0.10.0/linux-x86_64/lyssna.deb";
  const tar = "releases/0.10.0/linux-x86_64/lyssna.tar.gz";
  const release = (artifact, size, target = "linux-x86_64") =>
    envelope({ version: "0.10.0", target, artifact, size, sha256: "a".repeat(64), notes: "" });
  assert.equal((await request("latest/Lyssna.AppImage")).status, 404);
  assert.equal((await request("latest/lyssna.deb")).status, 404);
  assert.equal((await request("latest/lyssna.tar.gz")).status, 404);
  assert.equal((await put(appImage, "appimg")).status, 201);
  assert.equal((await put(deb, "debpkg")).status, 201);
  assert.equal((await put(tar, "targz!")).status, 201);
  assert.equal((await put("releases/0.10.0/linux-x86_64/other.bin", "x")).status, 404);
  assert.equal((await put(appImageChannel, release(deb, 6))).status, 400);
  assert.equal((await put(debChannel, release(appImage, 6))).status, 400);
  assert.equal((await put(tarChannel, release(deb, 6))).status, 400);
  assert.equal((await put(appImageChannel, release(appImage, 6))).status, 201);
  assert.equal((await put(debChannel, release(deb, 6))).status, 201);
  assert.equal((await put(tarChannel, release(tar, 6))).status, 201);
  for (const path of ["latest/Lyssna.AppImage", "Lyssna.AppImage"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "appimg");
    assert.equal(response.headers.get("Content-Type"), "application/octet-stream");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="Lyssna.AppImage"');
    assert.equal(response.headers.get("X-Lyssna-Version"), "0.10.0");
  }
  for (const path of ["latest/lyssna.deb", "lyssna.deb"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "debpkg");
    assert.equal(response.headers.get("Content-Type"), "application/vnd.debian.binary-package");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="lyssna.deb"');
    assert.equal(response.headers.get("X-Lyssna-Version"), "0.10.0");
  }
  for (const path of ["latest/lyssna.tar.gz", "lyssna.tar.gz"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "targz!");
    assert.equal(response.headers.get("Content-Type"), "application/gzip");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="lyssna.tar.gz"');
    assert.equal(response.headers.get("X-Lyssna-Version"), "0.10.0");
  }
});

test("Android releases use their own channel, fixed link and screenshots", async () => {
  const { put, request, envelope } = setup();
  const channel = "channels/stable/lyssna-android-arm64.json";
  const apk = "releases/0.2.0/android-arm64/Lyssna.apk";
  const image = "releases/0.2.0/android-arm64/notes-1.webp";
  const release = (artifact, target = "android-arm64") => envelope({ version: "0.2.0", target, artifact, size: 3, sha256: "a".repeat(64), notes: "", spotify: "9.2.4.2659", images: [] });
  assert.equal((await request("latest/Lyssna.apk")).status, 404);
  assert.equal((await put(apk, "apk")).status, 201);
  assert.equal((await put(image, "webp")).status, 201);
  assert.equal((await put("releases/0.2.0/android-arm64/other.apk", "apk")).status, 404);
  assert.equal((await put("releases/0.2.0/android-arm64/notes-1.png", "png")).status, 404);
  assert.equal((await put(channel, release(image))).status, 400);
  assert.equal((await put(channel, release(apk, "windows-x86_64"))).status, 400);
  assert.equal((await put(channel, release(apk))).status, 201);
  assert.equal((await request(image)).headers.get("Content-Type"), "image/webp");
  for (const path of ["latest/Lyssna.apk", "Lyssna.apk"]) {
    const response = await request(path);
    assert.equal(await response.text(), "apk");
    assert.equal(response.headers.get("Content-Type"), "application/vnd.android.package-archive");
    assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="Lyssna.apk"');
  }
});

test("a fixed link serves nothing when the channel's signature fails", async () => {
  const { objects, put, request, envelope } = setup();
  await put("releases/0.4.0/windows-x86_64/lyssna.exe", "first");
  const signed = JSON.parse(envelope({ version: "0.4.0", target: "windows-x86_64", artifact: "releases/0.4.0/windows-x86_64/lyssna.exe", size: 5, sha256: "a".repeat(64), notes: "" }));
  signed.signature = Buffer.alloc(64).toString("base64");
  objects.set("channels/stable/lyssna-windows-x86_64.json", { bytes: new TextEncoder().encode(JSON.stringify(signed)), type: "application/json" });
  assert.equal((await request("latest/lyssna.exe")).status, 404);
});

test("full downloads are counted by day, platform, kind and version", async () => {
  const { put, envelope, env } = setup();
  const counted = [];
  env.STATS = {
    prepare: (sql) => ({
      bind: (...values) => ({ run: async () => counted.push(values.slice(1)) }),
      sql,
    }),
  };
  const pending = [];
  const ctx = { waitUntil: (promise) => pending.push(promise) };
  const get = (path, init) => worker.fetch(new Request(`https://updates.example.com/${path}`, init), env, ctx);
  const exe = "releases/0.7.0/windows-x86_64/lyssna.exe";
  await put(exe, "exe");
  await put("releases/0.7.0/windows-x86_64/source.zip", "src");
  await put("channels/stable/lyssna-windows-x86_64.json", envelope({ version: "0.7.0", target: "windows-x86_64", artifact: exe, size: 3, sha256: "a".repeat(64), notes: "" }));
  await get("lyssna_setup.exe");
  await get(exe);
  await get(exe, { method: "HEAD" });
  await get(exe, { headers: { "If-None-Match": '"etag"' } });
  await get("releases/0.7.0/windows-x86_64/source.zip");
  await get("channels/stable/lyssna-windows-x86_64.json");
  await Promise.all(pending);
  assert.deepEqual(counted, [
    ["windows", "download", "0.7.0"],
    ["windows", "update", "0.7.0"],
  ]);
});

test("stats answer empty before the counter is set up", async () => {
  const { request } = setup();
  const response = await request("stats.json");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await response.json(), { since: null, totals: [], versions: [], days: [] });
});
