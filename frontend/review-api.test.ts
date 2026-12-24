import { describe, expect, it, vi } from "vitest";
import { rpc } from "./bridge";
import {
  canReview,
  diffLines,
  editKinds,
  reviewCover,
  reviewPlayback,
  type ReviewSubmission,
} from "./review-api";

vi.mock("./bridge", () => ({ rpc: vi.fn() }));

describe("reviewPlayback", () => {
  const spotifyId = "0VjIjW4GlUZAMYd2vXMi3b";
  const spotifyUri = `spotify:track:${spotifyId}`;
  const isrc = "USUG11904206";
  const submission = {
    song_id: "song",
    proposed_links: [{ platform: "spotify", external_id: spotifyId }],
  } as ReviewSubmission;

  it("uses a linked YouTube Music recording with its offset", async () => {
    vi.mocked(rpc)
      .mockReset()
      .mockResolvedValueOnce({
        links: [
          { platform: "isrc", external_id: isrc },
          {
            platform: "youtube_music",
            external_id: "4NRXx6U8ABQ",
            offset_ms: 450,
          },
        ],
      });
    await expect(
      reviewPlayback({ ...submission, id: "linked" }, "youtube_music"),
    ).resolves.toEqual({ uri: "ytm:track:4NRXx6U8ABQ", isrc, offsetMs: 450 });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("keeps a legacy Spotify link available to look up the recording's ISRC", async () => {
    const track = {
      uri: spotifyUri,
      name: "Blinding Lights",
      duration_ms: 200_040,
    };
    vi.mocked(rpc)
      .mockReset()
      .mockResolvedValueOnce({ links: [] })
      .mockResolvedValueOnce(track)
      .mockResolvedValueOnce("ytm:track:4NRXx6U8ABQ");
    await expect(
      reviewPlayback({ ...submission, id: "search" }, "youtube_music"),
    ).resolves.toEqual({ uri: "ytm:track:4NRXx6U8ABQ", spotifyUri });
    expect(rpc).toHaveBeenNthCalledWith(2, "resolve_track", {
      uri: spotifyUri,
    });
    expect(rpc).toHaveBeenNthCalledWith(3, "resolve_review_youtube_music", {
      track,
    });
  });

  it("plays the Spotify link directly for Spotify reviewers", async () => {
    vi.mocked(rpc).mockReset();
    await expect(
      reviewPlayback({ ...submission, id: "spotify" }, "spotify"),
    ).resolves.toEqual({ uri: spotifyUri });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("resolves Spotify playback by ISRC for new submissions", async () => {
    const pending = {
      ...submission,
      id: "isrc-spotify",
      proposed_links: [{ platform: "isrc", external_id: isrc }],
    };
    vi.mocked(rpc)
      .mockReset()
      .mockResolvedValueOnce({ duration_ms: 200_040 })
      .mockResolvedValueOnce({ uri: spotifyUri });
    await expect(reviewPlayback(pending, "spotify")).resolves.toEqual({
      uri: spotifyUri,
      isrc,
      matched: true,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "resolve_track", {
      isrc,
      durationMs: 200_040,
    });
  });

  it("matches an ISRC-only review on YouTube Music using the song's metadata", async () => {
    const pending = {
      ...submission,
      id: "isrc-youtube",
      proposed_links: [{ platform: "isrc", external_id: isrc }],
    };
    vi.mocked(rpc)
      .mockReset()
      .mockResolvedValueOnce({
        title: "Blinding Lights",
        artists: ["The Weeknd"],
        album: "After Hours",
        duration_ms: 200_040,
      })
      .mockRejectedValueOnce(new Error("No Spotify match"))
      .mockResolvedValueOnce("ytm:track:4NRXx6U8ABQ");
    await expect(reviewPlayback(pending, "youtube_music")).resolves.toEqual({
      uri: "ytm:track:4NRXx6U8ABQ",
      isrc,
    });
    expect(rpc).toHaveBeenNthCalledWith(3, "resolve_review_youtube_music", {
      track: expect.objectContaining({
        name: "Blinding Lights",
        isrc,
        duration_ms: 200_040,
      }),
    });
  });
});

describe("reviewCover", () => {
  it("resolves pending submissions from proposed_links even when songId has no links yet", async () => {
    const cover = [{ url: "https://i.scdn.co/image/pending-cover" }];
    vi.mocked(rpc)
      .mockReset()
      .mockResolvedValueOnce({
        id: "sub-pending",
        song_id: "song-pending",
        proposed_links: [
          { platform: "spotify", external_id: "10bt2wAkFgCWRCEOyAyWT9" },
        ],
      })
      .mockResolvedValueOnce({
        id: "song-pending",
        title: "Pending",
        links: [],
      })
      .mockResolvedValueOnce({ album: { images: cover } });
    await expect(
      reviewCover({ submissionId: "sub-pending", songId: "song-pending" }),
    ).resolves.toEqual(cover);
  });
});

describe("diffLines", () => {
  it("marks added, removed and retimed lines", () => {
    const rows = diffLines(
      [
        { text: "Hello there", startMs: 1000 },
        { text: "Old line", startMs: 2000 },
        { text: "Same time", startMs: 3000 },
      ],
      [
        { text: "hello there ", startMs: 1200 },
        { text: "Same time", startMs: 3010 },
        { text: "New line", startMs: 4000 },
      ],
    );
    expect(rows).toEqual([
      { kind: "same", text: "hello there ", retimed: true },
      { kind: "removed", text: "Old line" },
      { kind: "same", text: "Same time", retimed: false },
      { kind: "added", text: "New line" },
    ]);
  });

  it("handles an empty side", () => {
    expect(diffLines([], [{ text: "a" }])).toEqual([
      { kind: "added", text: "a" },
    ]);
    expect(diffLines([{ text: "a" }], [])).toEqual([
      { kind: "removed", text: "a" },
    ]);
  });
});

describe("canReview", () => {
  it("allows reviewers and above", () => {
    expect(canReview("reviewer")).toBe(true);
    expect(canReview("admin")).toBe(true);
    expect(canReview("uploader")).toBe(false);
    expect(canReview(null)).toBe(false);
  });
});

describe("editKinds", () => {
  const word = (text: string, start: number) => ({
    text,
    start_ms: start,
    end_ms: start + 300,
  });
  const line = (words: [string, number][], extra = {}) => ({
    start_ms: words[0][1],
    end_ms: words[words.length - 1][1] + 300,
    text: words.map(([text]) => text).join(""),
    translation: "",
    romanization: "",
    words: words.map(([text, start]) => word(text, start)),
    background: false,
    opposite: false,
    ...extra,
  });
  const lyrics = (lines: ReturnType<typeof line>[]) =>
    ({ lines, source: "", instrumental: false, synced: true }) as never;
  const base = [
    line(
      [
        ["Placeholder ", 0],
        ["one", 400],
      ],
      { section: "Verse" },
    ),
    line([
      ["walk", 1000],
      ["ing", 1200],
      [" home", 1500],
    ]),
    line([
      ["Placeholder ", 2000],
      ["three", 2400],
    ]),
  ];

  it("names a sections-only edit", () => {
    const head = base.map((item, index) =>
      index === 2 ? { ...item, section: "Chorus" } : item,
    );
    expect(editKinds(lyrics(base), lyrics(head))).toEqual([
      { kind: "Sections", lines: 1 },
    ]);
  });

  it("tells syllable splits from timing and text", () => {
    const head = [
      line(
        [
          ["Placeholder ", 0],
          ["one", 600],
        ],
        { section: "Verse" },
      ),
      line([
        ["walking", 1000],
        [" home", 1500],
      ]),
      line([
        ["Something ", 2000],
        ["new", 2400],
      ]),
    ];
    expect(editKinds(lyrics(base), lyrics(head))).toEqual([
      { kind: "Lyrics", lines: 2 },
      { kind: "Syllables", lines: 1 },
      { kind: "Timing", lines: 1 },
    ]);
  });
});
