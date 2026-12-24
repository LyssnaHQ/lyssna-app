import { describe, expect, it } from "vitest";
import {
  appRows,
  osName,
  overall,
  popName,
  serversDown,
  type AppSide,
  type ConnectionReport,
  type Health,
} from "./connection-pill";

const app = (providers: AppSide["providers"]): AppSide => ({
  providers,
  nativeReady: true,
  nativeStatus: "Lyssna ready",
  lyricError: "",
  keysRefused: false,
});

const report = (health: Record<string, Health>): ConnectionReport => ({
  checked_at: 0,
  version: "1",
  os: "windows",
  arch: "x86_64",
  probes: Object.entries(health).map(([id, value]) => ({
    id,
    label: id,
    health: value,
    status: null,
    latency_ms: null,
    detail: "",
  })),
});

describe("Lyssna's servers", () => {
  it("are down when anything of Lyssna's hangs, even if the API's health check passes", () => {
    const hanging = report({
      lyssna_api: "ok",
      lyssna_key: "down",
      lyssna_account: "down",
      website: "ok",
    });
    expect(serversDown(hanging)).toBe(true);
    expect(overall(hanging, app([]), true)).toBe("down");
  });

  it("aren't blamed for this connection, an old session or another service", () => {
    expect(serversDown(report({ lyssna_api: "down", website: "down" }))).toBe(
      false,
    );
    expect(
      serversDown(report({ lyssna_account: "degraded", website: "ok" })),
    ).toBe(false);
    expect(serversDown(report({ spotify: "down", website: "ok" }))).toBe(false);
    expect(serversDown(null)).toBe(false);
  });
});

describe("connection rows", () => {
  it("lists a service only once it is signed in or has failed", () => {
    const labels = appRows(
      app([
        { id: "spotify", state: "connected" },
        { id: "youtube_music", state: "connecting" },
      ]),
    ).map((row) => row.label);
    expect(labels).toEqual(["Spotify session", "Player"]);
    expect(
      appRows(
        app([
          { id: "youtube_music", state: "error", error: "Cookies expired" },
        ]),
      )[0],
    ).toMatchObject({ health: "down", detail: "Cookies expired" });
  });

  it("doesn't count a song without lyrics as an issue", () => {
    const fine = report({ lyssna_api: "ok" });
    const song = (lyricError: string) => ({ ...app([]), lyricError });
    expect(overall(fine, song("No lyrics found for this song"), true)).toBe(
      "ok",
    );
    expect(overall(fine, song("Could not reach the sources"), true)).toBe(
      "degraded",
    );
  });

  it("names operating systems properly", () => {
    expect(osName("macos")).toBe("macOS");
    expect(osName("windows")).toBe("Windows");
  });

  it("names the API server's city and country", () => {
    expect(popName("vancouver-ca-priv-101-api.lyssna.org")).toBe(
      "Vancouver, CA",
    );
    expect(popName("new-york-us-ovhc-102-api.lyssna.org")).toBe("New York, US");
    expect(popName("api.lyssna.org")).toBe("api.lyssna.org");
  });
});
