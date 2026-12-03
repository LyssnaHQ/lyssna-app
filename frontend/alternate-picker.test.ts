import { describe, it, expect } from "vitest";
import { providerLabel } from "./alternate-picker";
import { loadsWhole } from "./state";

describe("multi-provider labels and routes", () => {
  it("labels providers cleanly from explicit provider id or URI prefix", () => {
    expect(providerLabel("spotify")).toBe("Spotify");
    expect(providerLabel("youtube_music")).toBe("YouTube Music");
    expect(providerLabel(undefined, "ytm:track:4NRXx6U8ABQ")).toBe(
      "YouTube Music",
    );
    expect(providerLabel(undefined, "spotify:track:0VjIjW4GlUZAMYd2vXMi3b")).toBe(
      "Spotify",
    );
  });

  it("treats namespaced YouTube Music playlists and albums as whole-loading pages", () => {
    expect(loadsWhole("playlist:ytm:PLroadtrip99")).toBe(true);
    expect(loadsWhole("album:ytm:MPREb_afterhours")).toBe(true);
    expect(loadsWhole("artist:ytm:UC0WP5P-ufpRfjbNrmOWwLBQ")).toBe(false);
  });
});
