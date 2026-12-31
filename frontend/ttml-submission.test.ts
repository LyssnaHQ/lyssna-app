import { beforeEach, describe, expect, it, vi } from "vitest";
import { rpc } from "./bridge";
import { parseText, toTtml } from "./ttml-creator-model";
import { sectionsForUpload, youtubeMusicUploadBlock } from "./ttml-submission";
import type { Track } from "./types";

vi.mock("./bridge", () => ({ rpc: vi.fn() }));

const track: Track = {
  uri: "ytm:track:4NRXx6U8ABQ",
  name: "Example",
  artists: [],
  album: { id: "", uri: "", name: "", images: [] },
  duration_ms: 10_000,
  is_local: false,
};
const changes = {
  kind: "sections",
  sections: [],
  backgrounds: [],
  singers: [],
  mixed: [],
  leads: [],
  echoes: [],
  missing: [],
  commas: [],
  differs: [],
  earlier: [],
};
/** What Lyssna's align answers, with its lines as the API writes them. */
const aligned = (lines: object[], changed = true) => ({
  song: null,
  genius_text: "",
  unknown_sections: [],
  mode: "sections",
  changed,
  lines,
  sources: lines.map((_, index) => index),
  draft_text: "",
  changes,
});
const timed = () =>
  parseText("Morning comes around\nSing the melody").map((line, row) => ({
    ...line,
    units: line.units.map((unit, column) => ({
      ...unit,
      start: row * 3000 + column * 500,
      end: row * 3000 + (column + 1) * 500,
    })),
  }));

describe("TTML upload preparation", () => {
  beforeEach(() => vi.mocked(rpc).mockReset());

  it("adds matched Genius headers to the uploaded TTML without changing words or timing", async () => {
    const lines = timed();
    vi.mocked(rpc).mockResolvedValue(
      aligned([
        { ...lines[0], part: "Verse", sung_by: "Someone" },
        { ...lines[1], part: "Chorus" },
      ]),
    );
    const prepared = await sectionsForUpload(lines, track, true);
    expect(rpc).toHaveBeenCalledWith("genius_align", {
      track,
      request: { mode: "sections", lines, min_coverage: 0.5 },
    });
    expect(prepared.map((line) => line.part)).toEqual(["Verse", "Chorus"]);
    expect(prepared.map((line) => line.units)).toEqual(lines.map((line) => line.units));
    const ttml = toTtml(prepared, { name: track.name, artists: [] });
    expect(ttml).toContain('itunes:songPart="Verse"');
    expect(ttml).toContain('itunes:songPart="Chorus"');
  });

  it("keeps who sings each section, under the names the song credits", async () => {
    const lines = timed();
    const song = { ...track, artists: [{ name: "Kanye West" }] } as Track;
    const answer = aligned([
      { ...lines[0], part: "Verse", singer: "kanye west" },
      { ...lines[1], part: "Chorus", singer: "Kid Cudi" },
    ]);
    vi.mocked(rpc).mockResolvedValue(answer);
    const prepared = await sectionsForUpload(lines, song, true);
    expect(prepared.map((line) => line.singer)).toEqual(["Kanye West", "Kid Cudi"]);
    expect(prepared.map((line) => line.opposite)).toEqual(lines.map((line) => line.opposite));
    expect(prepared.map((line) => line.units)).toEqual(lines.map((line) => line.units));
    const headings = await sectionsForUpload(lines, song, false);
    expect(headings.map((line) => line.part)).toEqual(["Verse", "Chorus"]);
    expect(headings.some((line) => line.singer)).toBe(false);
  });

  it("keeps authored sections and still uploads if Genius is unavailable or mismatched", async () => {
    const lines = timed();
    const withPart = [{ ...lines[0], part: "Intro" }, lines[1]];
    expect(await sectionsForUpload(withPart, track, true)).toBe(withPart);
    expect(rpc).not.toHaveBeenCalled();

    vi.mocked(rpc).mockRejectedValueOnce(new Error("Genius unavailable"));
    expect(await sectionsForUpload(lines, track, true)).toBe(lines);
    vi.mocked(rpc).mockResolvedValueOnce(aligned(lines, false));
    expect(await sectionsForUpload(lines, track, true)).toBe(lines);
  });

  it("blocks known YouTube Music videos and leaves unknown types for backend verification", () => {
    expect(youtubeMusicUploadBlock({ ...track, ytm_video_type: "MUSIC_VIDEO" })).toContain("Song version");
    expect(youtubeMusicUploadBlock({ ...track, ytm_video_type: "MUSIC_AUDIO" })).toBeUndefined();
    expect(youtubeMusicUploadBlock({ ...track, ytm_video_type: "UNKNOWN" })).toBeUndefined();
    expect(youtubeMusicUploadBlock({ ...track, uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b" })).toBeUndefined();
  });
});
