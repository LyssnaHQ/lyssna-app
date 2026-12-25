import { afterEach, describe, expect, it, vi } from "vitest";
import {
  choosePlaylistSongs,
  parsePlaylistId,
  playlistDue,
  readPlaylist,
  reconnectPlaylists,
  reviewedSongs,
  setSpotifyLibrary,
  unlinkPlaylist,
  withSubmissions,
  type Contribution,
  type PlaylistPreferences,
} from "./lyssna-playlists";
import type { ReviewSubmission } from "./review-api";
import type { Playlist } from "./types";

const track = (letter: string) => letter.repeat(22);
const song = (
  id: string,
  share: number,
  more: Partial<Contribution> = {},
): Contribution => ({
  song_id: id,
  spotify_id: track(id),
  title: id,
  artists: [],
  share,
  original: true,
  plays: 0,
  approved_at: "2026-12-01T00:00:00Z",
  ...more,
});
const sent = (
  id: string,
  status: string,
  more: Partial<ReviewSubmission> = {},
) =>
  ({
    id: `${id}-${status}`,
    song_id: id,
    song_title: id,
    kind: "new",
    status,
    submitter_id: "me",
    submitted_at: "2026-12-02T00:00:00Z",
    proposed_links: [{ platform: "spotify", external_id: track(id) }],
    ...more,
  }) as ReviewSubmission;
const newest = { order: "newest", includeMinor: false } as const;
const uris = (...letters: string[]) =>
  letters.map((letter) => `spotify:track:${track(letter)}`);

describe("Lyssna playlists", () => {
  it("leaves out minor credit unless asked", () => {
    const songs = [song("a", 100), song("b", 12)];
    expect(choosePlaylistSongs("submissions", newest, songs)).toMatchObject({
      tracks: uris("a"),
      excluded: 1,
    });
    expect(
      choosePlaylistSongs(
        "submissions",
        { ...newest, includeMinor: true },
        songs,
      ),
    ).toMatchObject({
      tracks: uris("a", "b"),
      excluded: 0,
      includesMinor: true,
    });
  });

  it("keeps originals out of Contributions", () => {
    const songs = [song("a", 100), song("b", 12, { original: false })];
    expect(choosePlaylistSongs("contributions", newest, songs).tracks).toEqual(
      uris("b"),
    );
  });

  it("sorts, counts songs without a link and drops repeated tracks", () => {
    const songs = [
      song("a", 100),
      song("b", 100, { approved_at: "2026-12-03T00:00:00Z" }),
      song("c", 100, { spotify_id: track("a") }),
      song("d", 100, { spotify_id: undefined }),
    ];
    expect(choosePlaylistSongs("submissions", newest, songs)).toMatchObject({
      tracks: uris("b", "a"),
      missing: 1,
    });
    expect(
      choosePlaylistSongs("submissions", { ...newest, order: "oldest" }, songs)
        .tracks,
    ).toEqual(uris("a", "b"));
  });

  it("uses the release each song was submitted for, even past the history", () => {
    const links = [{ platform: "spotify", external_id: track("x") }];
    const first = withSubmissions(
      [song("a", 100)],
      [sent("a", "approved", { proposed_links: links })],
    );
    expect(first.songs[0].spotify_id).toBe(track("x"));
    const later = withSubmissions([song("a", 100)], [], first.approved);
    expect(later.songs[0].spotify_id).toBe(track("x"));
  });

  it("counts waiting syncs as minor and skips refused ones", () => {
    const { songs } = withSubmissions(
      [],
      [sent("a", "pending"), sent("b", "rejected")],
    );
    expect(choosePlaylistSongs("submissions", newest, songs).tracks).toEqual(
      [],
    );
    expect(
      choosePlaylistSongs(
        "submissions",
        { ...newest, includeMinor: true },
        songs,
      ).tracks,
    ).toEqual(uris("a"));
  });

  it("lists only other people's syncs this reviewer approved", () => {
    const by = { decided_by: "me", submitter_id: "them" };
    const reviewed = reviewedSongs(
      [
        sent("a", "approved", by),
        sent("b", "approved", { decided_by: "me" }),
        sent("c", "approved", { ...by, decided_by: "other" }),
        sent("d", "approved", { ...by, instrumental: true }),
      ],
      "me",
    );
    expect([...reviewed.keys()]).toEqual(["a"]);
    expect(
      choosePlaylistSongs("combined", newest, [song("a", 5)], reviewed),
    ).toMatchObject({ tracks: uris("a"), excluded: 0 });
  });

  it("refreshes after changes, on a timer, or never", () => {
    const prefs = {
      id: track("p"),
      order: "newest",
      includeMinor: false,
      schedule: "upload",
      lastRun: 1_000_000,
    } as PlaylistPreferences;
    const at = { startedAt: 500_000, changedAt: 0 };
    expect(playlistDue("submissions", prefs, at)).toBeUndefined();
    expect(
      playlistDue("submissions", prefs, { ...at, changedAt: 1_010_000 }),
    ).toBe(1_060_000);
    expect(
      playlistDue("submissions", prefs, { ...at, startedAt: 9_000_000 }),
    ).toBe(9_005_000);
    expect(
      playlistDue("reviewed", prefs, { ...at, startedAt: 9_000_000 }),
    ).toBeUndefined();
    expect(playlistDue("reviewed", { ...prefs, schedule: "6" }, at)).toBe(
      22_600_000,
    );
    expect(
      playlistDue("reviewed", { ...prefs, schedule: "manual" }, at),
    ).toBeUndefined();
    expect(
      playlistDue("submissions", { ...prefs, id: undefined }, at),
    ).toBeUndefined();
  });

  describe("reconnecting", () => {
    const account = { id: "me", username: "ada", role: "user" };
    const playlist = (letter: string, name: string, owner = "spot") =>
      ({ id: track(letter), name, owner: { id: owner } }) as Playlist;
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    afterEach(() => {
      stored.clear();
      setSpotifyLibrary();
    });

    it("links a playlist that already has the name", () => {
      setSpotifyLibrary("spot", [
        playlist("a", "ada's Lyssna Submissions"),
        playlist("b", "Ada\u2019s lyssna contributions"),
        playlist("c", "ada's Lyssna Reviewed"),
      ]);
      reconnectPlaylists(account);
      expect(readPlaylist("me", "submissions")).toMatchObject({
        id: track("a"),
        name: "ada's Lyssna Submissions",
      });
      expect(readPlaylist("me", "contributions")).toMatchObject({
        id: track("b"),
        name: null,
      });
      expect(readPlaylist("me", "reviewed").id).toBeUndefined();
      reconnectPlaylists({ ...account, role: "reviewer" });
      expect(readPlaylist("me", "reviewed").id).toBe(track("c"));
    });

    it("leaves unlinked, shared and ambiguous playlists alone", () => {
      setSpotifyLibrary("spot", [
        playlist("a", "ada's Lyssna Submissions"),
        playlist("b", "ada's Lyssna Contributions"),
        playlist("c", "ada's Lyssna Contributions"),
      ]);
      unlinkPlaylist("me", "submissions");
      reconnectPlaylists(account);
      expect(readPlaylist("me", "submissions").id).toBeUndefined();
      expect(readPlaylist("me", "contributions").id).toBeUndefined();
      setSpotifyLibrary("spot", [
        playlist("b", "ada's Lyssna Contributions", "someone"),
      ]);
      reconnectPlaylists(account);
      expect(readPlaylist("me", "contributions").id).toBeUndefined();
    });
  });

  it("reads playlist links, URIs and IDs", () => {
    const id = track("p");
    for (const text of [
      id,
      `spotify:playlist:${id}`,
      `https://open.spotify.com/playlist/${id}?si=abc`,
      ` https://open.spotify.com/intl-de/playlist/${id} `,
    ])
      expect(parsePlaylistId(text)).toBe(id);
    expect(
      parsePlaylistId(`https://open.spotify.com/album/${id}`),
    ).toBeUndefined();
  });
});
