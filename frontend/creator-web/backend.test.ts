import { beforeEach, expect, test, vi } from "vitest";
import type { Track } from "../types";

vi.mock("./engine", () => ({ engine: {} }));
vi.mock("./romanize", () => ({ romanizeLines: vi.fn() }));

class Stub {
  addEventListener() {}
}
const page = {
  addEventListener() {},
  dispatchEvent() {},
} as Record<string, any>;
vi.stubGlobal("window", page);
vi.stubGlobal("document", { addEventListener() {} });
vi.stubGlobal("Audio", Stub);
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });

const A = "4cOdK2wGLETKBW3PvgPWqT";
const B = "0VjIjW4GlUZAMYd2vXMi3b";
const ISRC = "GBAHT0600097";
const isrcLink = { platform: "isrc", external_id: ISRC };
const spotifyLink = (id: string) => ({ platform: "spotify", external_id: id });
const entry = (spotify_id: string | null, isrc: string) => ({
  spotify_id,
  title: "Uprising",
  artists: ["Muse"],
  duration_ms: 304000,
  isrcs: [isrc],
});
const file = {
  uri: "spotify:local:::Uprising:304",
  name: "Uprising",
  artists: [{ name: "Muse" }],
  album: { name: "" },
  duration_ms: 304000,
  is_local: true,
} as unknown as Track;

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
let tracks: unknown[];
let refusals: string[];
let sent: any[];
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (url.includes("/v1/tracks/resolve")) return answer({ tracks });
  sent.push(JSON.parse(String(init?.body)));
  const error = refusals.shift();
  return error ? answer({ error }, 409) : answer({ status: "pending" });
});

await import("./backend");
const call = (command: string, args: unknown) =>
  page.__TAURI_INTERNALS__.invoke(command, args);

beforeEach(() => {
  tracks = [entry(null, ISRC), entry(A, "GBAHT0600098"), entry(B, ISRC)];
  refusals = [];
  sent = [];
});

test("an upload names the Spotify copy that carries its ISRC", async () => {
  await call("local_match_isrc", { track: file, value: ISRC });
  await call("lyssna_submit", { track: file, ttml: "<tt/>" });
  expect(sent[0].links).toEqual([isrcLink, spotifyLink(B)]);
});

test("a linked Spotify song is the one the upload names", async () => {
  tracks = [entry(B, ISRC), entry(A, ISRC)];
  await call("local_match_isrc", {
    track: file,
    value: `https://open.spotify.com/track/${A}`,
  });
  await call("lyssna_submit", { track: file, ttml: "<tt/>" });
  expect(sent[0].links).toEqual([isrcLink, spotifyLink(A)]);
});

test("a song with no Spotify copy goes up by its ISRC", async () => {
  tracks = [entry(null, ISRC)];
  await call("local_match_isrc", { track: file, value: ISRC });
  await call("lyssna_submit", { track: file });
  expect(sent[0].links).toEqual([isrcLink]);
  expect(sent[0].instrumental).toBe(true);
});

test("IDs Lyssna files under two songs go again by ISRC alone", async () => {
  refusals = ["links_conflict"];
  await call("local_match_isrc", { track: file, value: ISRC });
  await call("lyssna_submit", {
    track: file,
    ttml: `<metadata><amll:meta key="spotifyId" value="${B}"/><amll:meta key="album" value="X"/></metadata>`,
  });
  expect(sent).toHaveLength(2);
  expect(sent[1].links).toEqual([isrcLink]);
  expect(sent[1].ttml).toBe(
    '<metadata><amll:meta key="album" value="X"/></metadata>',
  );
});
