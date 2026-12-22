import { describe, expect, it } from "vitest";
import { appRows, osName, popName, type AppSide } from "./connection-pill";

const app = (providers: AppSide["providers"]): AppSide => ({
  providers,
  nativeReady: true,
  nativeStatus: "Lyssna ready",
  lyricError: "",
  keysRefused: false,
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
