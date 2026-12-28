import type { SpellingRegionName } from "./format-check";
import { rpc } from "./bridge";
import { dismissDraft } from "./ttml-working";
import type { ReviewLock } from "./review-lock";
import type { Artwork, Line, Lyrics, ProviderId, Track } from "./types";

export type ReviewLane = "priority" | "backlog";
export type ReviewAction = "approve" | "reject" | "request-changes";
export type RejectReason =
  "low_effort" | "wrong_song" | "duplicate" | "spam" | "other";

export const REJECT_REASONS: [RejectReason, string][] = [
  ["low_effort", "Low effort"],
  ["wrong_song", "Wrong song"],
  ["duplicate", "Duplicate"],
  ["spam", "Spam"],
  ["other", "Other"],
];
// Mirrors the API's tier ladder; submissions only carry the index.
const TIER_NAMES = ["Lyssner", "Syncer", "Regular", "Trusted"];
export const tierName = (tier: number) => TIER_NAMES[tier] ?? `Tier ${tier}`;

export const GRADES: [1 | 2 | 3, string][] = [
  [3, "Clean"],
  [2, "Minor fixes"],
  [1, "Heavy fixes"],
];

export interface ReviewLink {
  platform: string;
  external_id: string;
  offset_ms?: number;
}

export interface ReviewSubmission {
  id: string;
  song_id: string;
  song_title: string;
  kind: "new" | "edit";
  /** Says the song has no lyrics; it carries no TTML. */
  instrumental?: boolean;
  base_revision_id?: string;
  head_revision_id?: string;
  submitter_id: string;
  submitter_name?: string;
  submitter_tier: number;
  status: string;
  proposed_links: ReviewLink[];
  major_rewrite: boolean;
  light_review: boolean;
  priority: boolean;
  submitted_at: string;
  decision_note?: string;
  decided_by?: string;
  decided_at?: string;
  head_score: number;
  head_votes: number;
  quality_grade?: number;
  last_activity_at?: string;
  /** What it was sent from. */
  client?: { kind: "web" | "app" | "unknown"; name?: string };
  /** Where it stands among everything waiting, from the front. */
  queue_position?: number | null;
  /** The reviewer working on it right now. */
  review_lock?: ReviewLock;
}

export interface ReviewComment {
  id: string;
  author_id: string;
  author_name?: string;
  avatar_url?: string | null;
  body: string;
  created_at: string;
}

export type ReviewTimelineEvent = {
  kind: string;
  /** Set on events that saved lyrics. */
  revision_id?: string;
  version?: number;
  /** Where restored lines came from; 0 is the lyrics before the submission. */
  restored_version?: number;
  restored_lines?: number;
  comment_id?: string;
  actor_id?: string;
  actor_name?: string;
  avatar_url?: string;
  note?: string;
  at: string;
};

export function timelineComments(
  events: ReviewTimelineEvent[],
): ReviewComment[] {
  return events.flatMap((event) =>
    event.kind === "comment" && event.comment_id && event.note
      ? [
          {
            id: event.comment_id,
            author_id: event.actor_id ?? "",
            author_name: event.actor_name,
            avatar_url: event.avatar_url ?? null,
            body: event.note,
            created_at: event.at,
          },
        ]
      : [],
  );
}

export const isReviewDecision = (event: ReviewTimelineEvent) =>
  event.kind === "changes_requested" ||
  event.kind === "approved" ||
  event.kind === "rejected";

export type ReviewVersion = ReviewTimelineEvent & {
  revision_id: string;
  version: number;
};
/** Every set of lyrics saved to a submission, newest first. */
export const reviewVersions = (events: ReviewTimelineEvent[]) =>
  events
    .filter(
      (event): event is ReviewVersion => !!event.revision_id && !!event.version,
    )
    .sort((a, b) => b.version - a.version);

/** Something a reviewer did to a submission, unless its sender did it. */
export const isReviewerActivity = (event: ReviewTimelineEvent) =>
  event.kind === "comment" ||
  event.kind === "edited" ||
  isReviewDecision(event);

const DECISIONS = new Map([
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["changes_requested", "Changes requested"],
  ["reverted", "Reverted"],
]);
export const decisionLabel = (status: string) => DECISIONS.get(status);

interface ReviewSong {
  id: string;
  title: string;
  artists?: string[];
  album?: string;
  duration_ms?: number;
  cover_url?: string;
  links?: ReviewLink[];
}

const get = <T>(path: string) =>
  rpc<T>("lyssna_review", { method: "get", path });
const post = <T>(path: string, body: object = {}) =>
  rpc<T>("lyssna_review", { method: "post", path, body });

export const MODERATOR_ROLES = ["moderator", "admin"];

export type CapitalisationStyle = "normal" | "lowercase" | "uppercase";

/** Moderators override the capitalisation a song's title implies. */
export const setSongStyle = (songId: string, style: CapitalisationStyle) =>
  rpc("lyssna_review", {
    method: "put",
    path: "/v1/admin/format-check/styles",
    body: { song_id: songId, style },
  });

export interface AlbumStyle {
  id: string;
  spotify_album_id: string;
  album: string | null;
  artist: string | null;
  style: CapitalisationStyle;
}

export const albumStyle = async (albumId: string) =>
  (
    await get<{ styles: AlbumStyle[] }>(
      `/v1/admin/format-check/album-styles?spotify_album_id=${albumId}`,
    )
  ).styles.find((style) => style.spotify_album_id === albumId);

/** Moderators override the capitalisation of every song on an album. */
export const setAlbumStyle = (
  albumId: string,
  style: CapitalisationStyle,
  album?: string,
  artist?: string,
) =>
  rpc<AlbumStyle>("lyssna_review", {
    method: "put",
    path: "/v1/admin/format-check/album-styles",
    body: { spotify_album_id: albumId, style, album, artist },
  });

export const removeAlbumStyle = (id: string) =>
  rpc("lyssna_review", {
    method: "delete",
    path: `/v1/admin/format-check/album-styles/${id}`,
  });

/** Moderators set an artist's regional spelling, for every song they lead. */
export const setArtistSpelling = (artist: string, region: SpellingRegionName) =>
  rpc("lyssna_review", {
    method: "put",
    path: "/v1/admin/format-check/spelling-regions",
    body: { artist, region },
  });

export const reviewQueue = (lane: ReviewLane, limit = 50) =>
  get<ReviewSubmission[]>(`/v1/queue?lane=${lane}&limit=${limit}`);

/** Submissions waiting for their sender's changes, newest request first. */
export async function reviewChanges() {
  const found = new Map<string, ReviewSubmission>();
  for (let offset = 0; ; offset += 200) {
    const page = await get<ReviewSubmission[]>(
      `/v1/submissions?status=open&limit=200&offset=${offset}`,
    );
    if (!Array.isArray(page)) break;
    const before = found.size;
    for (const item of page) found.set(item.id, item);
    if (page.length < 200 || found.size === before) break;
  }
  const at = (item: ReviewSubmission) =>
    Date.parse(item.decided_at ?? item.submitted_at) || 0;
  return [...found.values()]
    .filter((item) => item.status === "changes_requested")
    .sort((a, b) => at(b) - at(a));
}

export interface PendingSubmission {
  id: string;
  song_id: string;
  title: string;
  artists?: string[];
  spotify_id?: string;
  cover_url?: string;
  submitted_at: string;
}
/** What everyone may see of the queue, longest waiting first. */
export async function publicQueue() {
  const found = new Map<string, PendingSubmission>();
  for (let offset = 0; ;) {
    const page = await get<{
      submissions: PendingSubmission[];
      total: number;
    } | null>(`/v1/submissions/pending?limit=100&offset=${offset}`);
    if (!page?.submissions?.length) break;
    const before = found.size;
    for (const item of page.submissions) found.set(item.id, item);
    offset += page.submissions.length;
    if (offset >= page.total || found.size === before) break;
  }
  return [...found.values()].sort(
    (a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at),
  );
}

export async function reviewHistory(offset: number) {
  const limit = 100;
  const maxOffset = 100_000;
  const submissions =
    (await get<ReviewSubmission[]>(
      `/v1/submissions?status=all&limit=${limit}&offset=${offset}`,
    )) ?? [];
  return {
    items: submissions.filter((item) => decisionLabel(item.status)),
    nextOffset:
      submissions.length === limit && offset < maxOffset
        ? offset + limit
        : undefined,
  };
}
export const reviewSubmission = (id: string) =>
  get<ReviewSubmission>(`/v1/submissions/${id}`);
export const reviewComments = (id: string) =>
  get<ReviewComment[]>(`/v1/submissions/${id}/comments`);
export const reviewTimeline = async (id: string) =>
  (
    await get<{ events: ReviewTimelineEvent[] }>(
      `/v1/submissions/${encodeURIComponent(id)}/timeline`,
    )
  ).events;
export const addReviewComment = (id: string, body: string) =>
  post<ReviewComment>(`/v1/submissions/${id}/comments`, { body });
/** Lines count every line of the file from 0, backing vocals included. */
export type RestoreLine =
  | { op: "replace"; line: number; from: number }
  | { op: "insert"; after: number; from: number }
  | { op: "remove"; line: number };
/** Takes one line back from an earlier version, as a new version. */
export const restoreReviewLine = (
  submission: ReviewSubmission,
  from: string,
  line: RestoreLine,
) =>
  post<ReviewSubmission>(`/v1/submissions/${submission.id}/restore-lines`, {
    head_revision_id: submission.head_revision_id,
    from_revision_id: from,
    ops: [line],
  });
export const revisionTtml = (id: string) =>
  get<string>(`/v1/revisions/${id}/ttml`);
export const decideReview = (
  id: string,
  action: ReviewAction,
  decision: {
    grade?: number;
    reason?: RejectReason;
    note?: string;
    /** Refused when the submission has a newer version than this. */
    expected_head_revision_id?: string;
  },
) => post<ReviewSubmission>(`/v1/submissions/${id}/${action}`, decision);
/** Saves corrected lyrics as the submission's new version. */
export const saveReviewTtml = (
  id: string,
  ttml: string,
  revision?: string,
  assist?: object,
) =>
  rpc<ReviewSubmission>("lyssna_review", {
    method: "put",
    path: `/v1/submissions/${id}/ttml`,
    body: { ttml, expected_head_revision_id: revision, assist },
  });

function spotifyReviewUri(links?: ReviewLink[]) {
  const id = links?.find(
    (link) =>
      link.platform === "spotify" && /^[A-Za-z0-9]{22}$/.test(link.external_id),
  )?.external_id;
  return id ? `spotify:track:${id}` : undefined;
}

function reviewIsrc(links?: ReviewLink[]) {
  return links
    ?.filter((link) => link.platform === "isrc")
    .map((link) => link.external_id.replace(/[ -]/g, "").toUpperCase())
    .find((isrc) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc));
}

const MAX_CACHE = 256;
function cacheSet<K, V>(map: Map<K, V>, key: K, value: V) {
  map.set(key, value);
  if (map.size > MAX_CACHE) map.delete(map.keys().next().value!);
}

const linkedSongs = new Map<string, Promise<ReviewSong | undefined>>();
function linkedSongById(songId: string) {
  let pending = linkedSongs.get(songId);
  if (!pending) {
    pending = get<ReviewSong>(`/v1/songs/${encodeURIComponent(songId)}`)
      .catch(() => undefined)
      .then((song) => {
        if (!song && linkedSongs.get(songId) === pending)
          linkedSongs.delete(songId);
        return song;
      });
    cacheSet(linkedSongs, songId, pending);
  }
  return pending;
}

const linkedReviewSong = (submission: ReviewSubmission) =>
  get<ReviewSong>(`/v1/songs/${encodeURIComponent(submission.song_id)}`).catch(
    () => undefined,
  );

const submissionCache = new Map<
  string,
  Promise<ReviewSubmission | undefined>
>();
const submissionSongIds = new Map<string, string>();

export function rememberSubmissionSong(submissionId: string, songId: string) {
  if (submissionId && songId) cacheSet(submissionSongIds, submissionId, songId);
}

/** Cached submission lookup for lightweight UI metadata like artwork. */
export function cachedReviewSubmission(id: string) {
  let found = submissionCache.get(id);
  if (!found) {
    found = reviewSubmission(id)
      .then((sub) => {
        if (sub.song_id) rememberSubmissionSong(id, sub.song_id);
        return sub;
      })
      .catch(() => {
        if (submissionCache.get(id) === found) submissionCache.delete(id);
        return undefined;
      });
    cacheSet(submissionCache, id, found);
  }
  return found;
}

function reviewRecording(submission: ReviewSubmission, song?: ReviewSong) {
  return {
    spotifyUri:
      spotifyReviewUri(submission.proposed_links) ??
      spotifyReviewUri(song?.links),
    isrc: reviewIsrc(submission.proposed_links) ?? reviewIsrc(song?.links),
    durationMs: song?.duration_ms,
  };
}

type ReviewRecording = ReturnType<typeof reviewRecording>;

export interface ReviewPlayback {
  uri: string;
  isrc?: string;
  /** Metadata lookup for reviews that predate the recording's ISRC link. */
  spotifyUri?: string;
  /** Spotify's song was found by its ISRC, not linked by the submitter. */
  matched?: boolean;
  offsetMs?: number;
}

export async function reviewPlayback(
  submission: ReviewSubmission,
  provider: ProviderId,
): Promise<ReviewPlayback | undefined> {
  const proposed = reviewRecording(submission);
  if (provider === "spotify" && proposed.spotifyUri)
    return { uri: proposed.spotifyUri, isrc: proposed.isrc };

  const song = await linkedReviewSong(submission);
  const recording = reviewRecording(submission, song);
  const { isrc, spotifyUri } = recording;
  if (provider === "spotify") {
    const uri = spotifyUri ?? (await reviewSong(submission, recording))?.uri;
    return uri ? { uri, isrc, matched: !spotifyUri && !!isrc } : undefined;
  }
  const target = isrc ? { isrc } : { spotifyUri };
  const linked = [
    ...(song?.links ?? []),
    ...(submission.proposed_links ?? []),
  ].find(
    (link) =>
      link.platform === "youtube_music" &&
      /^[A-Za-z0-9_-]{11}$/.test(link.external_id),
  );
  if (linked) {
    return {
      uri: `ytm:track:${linked.external_id}`,
      ...target,
      offsetMs: linked.offset_ms,
    };
  }
  const track =
    (await reviewSong(submission, recording)) ??
    (isrc && song?.duration_ms && song.artists?.length
      ? {
          uri: `isrc:${isrc}`,
          name: song.title,
          isrc,
          artists: song.artists.map((name) => ({ name })),
          album: { id: "", uri: "", name: song.album ?? "", images: [] },
          duration_ms: song.duration_ms,
          is_local: false,
        }
      : undefined);
  if (!track) return undefined;
  const uri = await rpc<string | null>("resolve_review_youtube_music", {
    track,
  });
  return uri ? { uri, ...target } : undefined;
}

const songs = new Map<string, Promise<Track | undefined>>();
const resolvedCovers = new Map<string, Artwork[] | null>();
const coverRequests = new Map<string, Promise<Artwork[] | null>>();

export interface ReviewCoverTarget {
  submission?: ReviewSubmission;
  submissionId?: string;
  songId?: string;
}

function coverLookupIds(target: ReviewCoverTarget) {
  const submissionId = target.submission?.id ?? target.submissionId;
  const songId =
    target.songId ??
    target.submission?.song_id ??
    (submissionId ? submissionSongIds.get(submissionId) : undefined);
  return { submissionId, songId };
}

/** Synchronously returns cached cover artwork for a feedback or review row. */
export function peekReviewCover(
  target: ReviewCoverTarget,
): Artwork[] | null | undefined {
  const { submissionId, songId } = coverLookupIds(target);
  if (songId) {
    const bySong = resolvedCovers.get(`song:${songId}`);
    if (bySong !== undefined) return bySong;
  }
  if (submissionId) {
    const bySub = resolvedCovers.get(`sub:${submissionId}`);
    if (bySub !== undefined) return bySub;
  }
  return undefined;
}

/** Fast artwork lookup: prefers Lyssna's own `song.cover_url` (1 request)
 *  before falling back to Spotify/catalogue `resolve_track`. */
export function reviewCover(
  target: ReviewCoverTarget,
): Promise<Artwork[] | null> {
  const cached = peekReviewCover(target);
  if (cached !== undefined) return Promise.resolve(cached);
  const { submissionId, songId } = coverLookupIds(target);
  const key = songId
    ? `song:${songId}`
    : submissionId
      ? `sub:${submissionId}`
      : undefined;
  if (!key) return Promise.resolve(null);
  const existing = coverRequests.get(key);
  if (existing) return existing;

  const storeCover = (
    images: Artwork[] | null,
    resolvedSongId?: string,
    resolvedSubId?: string,
  ) => {
    if (images?.length) {
      if (resolvedSongId)
        cacheSet(resolvedCovers, `song:${resolvedSongId}`, images);
      if (resolvedSubId)
        cacheSet(resolvedCovers, `sub:${resolvedSubId}`, images);
    }
    return images;
  };

  const pending = (async (): Promise<Artwork[] | null> => {
    let sub = target.submission;
    let resolvedSongId = songId;
    let song: ReviewSong | undefined;
    if (!sub && submissionId) {
      // Pending new songs only carry Spotify/ISRC links on the submission's
      // `proposed_links` (not on `/v1/songs/{id}` yet), so fetch in parallel.
      const [foundSub, foundSong] = await Promise.all([
        cachedReviewSubmission(submissionId),
        resolvedSongId
          ? linkedSongById(resolvedSongId)
          : Promise.resolve(undefined),
      ]);
      sub = foundSub;
      song = foundSong;
      resolvedSongId ??= sub?.song_id;
      if (resolvedSongId) {
        const hit = resolvedCovers.get(`song:${resolvedSongId}`);
        if (hit !== undefined)
          return storeCover(hit, resolvedSongId, submissionId);
      }
    }
    if (song?.cover_url?.startsWith("https://")) {
      return storeCover(
        [{ url: song.cover_url }],
        resolvedSongId,
        submissionId,
      );
    }
    let spotifyUri =
      spotifyReviewUri(sub?.proposed_links) ?? spotifyReviewUri(song?.links);
    let isrc = reviewIsrc(sub?.proposed_links) ?? reviewIsrc(song?.links);
    if (!spotifyUri && !song && resolvedSongId) {
      song = await linkedSongById(resolvedSongId);
      if (song?.cover_url?.startsWith("https://")) {
        return storeCover(
          [{ url: song.cover_url }],
          resolvedSongId,
          submissionId,
        );
      }
      spotifyUri =
        spotifyReviewUri(sub?.proposed_links) ?? spotifyReviewUri(song?.links);
      isrc = reviewIsrc(sub?.proposed_links) ?? reviewIsrc(song?.links);
    }
    if (spotifyUri || isrc) {
      const track = sub
        ? await reviewSong(sub, {
            spotifyUri,
            isrc,
            durationMs: song?.duration_ms,
          })
        : await rpc<Track>("resolve_track", {
            ...(spotifyUri && { uri: spotifyUri }),
            ...(isrc && { isrc }),
            ...(song?.duration_ms && { durationMs: song.duration_ms }),
          }).catch(() => undefined);
      const images = track?.album?.images?.length ? track.album.images : null;
      return storeCover(images, resolvedSongId, submissionId);
    }
    const ytmId = [...(sub?.proposed_links ?? []), ...(song?.links ?? [])].find(
      (link) =>
        link.platform === "youtube_music" &&
        /^[A-Za-z0-9_-]{11}$/.test(link.external_id),
    )?.external_id;
    if (ytmId) {
      return storeCover(
        [{ url: `https://i.ytimg.com/vi/${ytmId}/hqdefault.jpg` }],
        resolvedSongId,
        submissionId,
      );
    }
    return null;
  })().finally(() => {
    if (coverRequests.get(key) === pending) coverRequests.delete(key);
  });

  coverRequests.set(key, pending);
  return pending;
}

/** The Spotify song a submission is for, with its artists and cover. */
export function reviewSong(
  submission: ReviewSubmission,
  recording?: ReviewRecording,
) {
  if (submission.song_id)
    rememberSubmissionSong(submission.id, submission.song_id);
  let song = songs.get(submission.id);
  if (!song) {
    const proposed = reviewRecording(submission);
    song = (
      recording || proposed.spotifyUri
        ? Promise.resolve(recording ?? proposed)
        : linkedReviewSong(submission).then((song) =>
            reviewRecording(submission, song),
          )
    )
      .then(({ spotifyUri, isrc, durationMs }) =>
        spotifyUri || isrc
          ? rpc<Track>("resolve_track", {
              ...(spotifyUri && { uri: spotifyUri }),
              ...(isrc && { isrc }),
              ...(durationMs && { durationMs }),
            })
          : undefined,
      )
      .catch(() => undefined)
      .then((track) => {
        if (!track) songs.delete(submission.id);
        else if (track.album?.images?.length) {
          if (submission.song_id)
            cacheSet(
              resolvedCovers,
              `song:${submission.song_id}`,
              track.album.images,
            );
          cacheSet(resolvedCovers, `sub:${submission.id}`, track.album.images);
        }
        return track;
      });
    cacheSet(songs, submission.id, song);
  }
  return song;
}

export type PlaybackLimit = "explicit" | "region" | "account";
/** What stops a Spotify song from playing here: `null` when nothing does,
 *  `undefined` when Spotify can't say. */
export const playbackLimit = (uri: string) =>
  rpc<PlaybackLimit | null>("track_restriction", { uri }).catch(
    () => undefined,
  );

/** Downloads a song ahead of Play. */
export const prepareSong = (uri: string) =>
  rpc("prepare_song", { uri }).catch(() => {});

/** Approved lyrics go live, so the app drops its saved answers for the song. */
export async function reviewPublished(
  submission: ReviewSubmission,
  revision?: string,
) {
  const track = await reviewSong(submission);
  if (!track) return;
  dismissDraft(track.uri);
  await rpc("lyssna_published", { track, revision }).catch(() => {});
}

export const REVIEWER_ROLES = ["reviewer", "moderator", "admin"];
export const canReview = (role?: string | null) =>
  !!role && REVIEWER_ROLES.includes(role);

/** Lyssna lets Trusted users (tier 3) and every role above the tiers decide
 *  which songs are instrumental. */
export const canMarkInstrumental = (role?: string | null, tier = 0) =>
  !!role && (["uploader", ...REVIEWER_ROLES].includes(role) || tier >= 3);

export interface DiffLine {
  text: string;
  startMs?: number;
}
export type DiffRow =
  | { kind: "same"; text: string; retimed: boolean }
  | { kind: "added"; text: string }
  | { kind: "removed"; text: string };

// A line counts as retimed when its start moves more than this.
const RETIMED_MS = 40;

/** What an edit changes line by line: lines matched by their words, and
 *  matched lines flagged when their timing moved. */
export function diffLines(base: DiffLine[], head: DiffLine[]): DiffRow[] {
  const baseKeys = base.map((line) => line.text.trim().toLowerCase());
  const headKeys = head.map((line) => line.text.trim().toLowerCase());
  const sameRow = (b: DiffLine, h: DiffLine): DiffRow => ({
    kind: "same",
    text: h.text,
    retimed:
      b.startMs !== undefined &&
      h.startMs !== undefined &&
      Math.abs(b.startMs - h.startMs) > RETIMED_MS,
  });
  let prefix = 0;
  const minLen = Math.min(base.length, head.length);
  while (prefix < minLen && baseKeys[prefix] === headKeys[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    baseKeys[base.length - 1 - suffix] === headKeys[head.length - 1 - suffix]
  )
    suffix++;

  const rows = base.length - prefix - suffix;
  const cols = head.length - prefix - suffix;
  const out: DiffRow[] = [];
  for (let i = 0; i < prefix; i++) out.push(sameRow(base[i], head[i]));

  if (rows > 0 && cols > 0) {
    const width = cols + 1;
    const lengths = new Uint16Array((rows + 1) * width);
    for (let row = rows - 1; row >= 0; row--) {
      const bk = baseKeys[prefix + row];
      const rOff = row * width;
      const nextOff = (row + 1) * width;
      for (let col = cols - 1; col >= 0; col--) {
        lengths[rOff + col] =
          bk === headKeys[prefix + col]
            ? lengths[nextOff + col + 1] + 1
            : Math.max(lengths[nextOff + col], lengths[rOff + col + 1]);
      }
    }
    let row = 0;
    let col = 0;
    while (row < rows && col < cols) {
      if (baseKeys[prefix + row] === headKeys[prefix + col]) {
        out.push(sameRow(base[prefix + row], head[prefix + col]));
        row++;
        col++;
      } else if (lengths[(row + 1) * width + col] >= lengths[row * width + col + 1])
        out.push({ kind: "removed", text: base[prefix + row++].text });
      else out.push({ kind: "added", text: head[prefix + col++].text });
    }
    while (row < rows)
      out.push({ kind: "removed", text: base[prefix + row++].text });
    while (col < cols)
      out.push({ kind: "added", text: head[prefix + col++].text });
  } else {
    for (let i = 0; i < rows; i++)
      out.push({ kind: "removed", text: base[prefix + i].text });
    for (let j = 0; j < cols; j++)
      out.push({ kind: "added", text: head[prefix + j].text });
  }

  for (let i = 0; i < suffix; i++)
    out.push(sameRow(base[base.length - suffix + i], head[head.length - suffix + i]));
  return out;
}

const EDIT_KINDS = [
  "Lyrics",
  "Sections",
  "Singers",
  "Syllables",
  "Timing",
  "Background vocals",
  "Translations",
  "Romanization",
] as const;
export type EditKind = (typeof EDIT_KINDS)[number];

const lineKey = (line: Line) =>
  `${line.background ? "bg:" : ""}${line.text.trim().toLowerCase()}`;
const voicedWords = (line: Line) =>
  line.words
    .filter((word) => word.sung_by)
    .map((word) => `${word.text.trim()}:${word.sung_by}`)
    .join("|");
const moved = (a: number, b: number) => Math.abs(a - b) > RETIMED_MS;

/** What sort of edit a submission is, with how many lines each kind touches,
 *  so a reviewer can tell a sections pass from a retime at a glance. */
export function editKinds(
  before: Lyrics,
  after: Lyrics,
): { kind: EditKind; lines: number }[] {
  const base = before.lines;
  const head = after.lines;
  const baseKeys = base.map(lineKey);
  const headKeys = head.map(lineKey);
  let prefix = 0;
  const minLen = Math.min(base.length, head.length);
  while (prefix < minLen && baseKeys[prefix] === headKeys[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    baseKeys[base.length - 1 - suffix] === headKeys[head.length - 1 - suffix]
  )
    suffix++;

  const counts = new Map<EditKind, number>();
  const add = (kind: EditKind) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const unmatched = (line: Line) =>
    add(line.background ? "Background vocals" : "Lyrics");
  const comparePair = (a: Line, b: Line) => {
    if (
      (a.section ?? "") !== (b.section ?? "") ||
      (a.section_singer ?? "") !== (b.section_singer ?? "")
    )
      add("Sections");
    if (
      a.opposite !== b.opposite ||
      JSON.stringify(a.voice_colors) !== JSON.stringify(b.voice_colors) ||
      a.sung_by !== b.sung_by ||
      voicedWords(a) !== voicedWords(b)
    )
      add("Singers");
    const split = (line: Line) =>
      line.words.map((word) => word.text.trim()).join("|");
    if (split(a) !== split(b)) add("Syllables");
    else if (
      moved(a.start_ms, b.start_ms) ||
      moved(a.end_ms, b.end_ms) ||
      a.words.some(
        (word, at) =>
          moved(word.start_ms, b.words[at].start_ms) ||
          moved(word.end_ms, b.words[at].end_ms),
      )
    )
      add("Timing");
    if (a.translation.trim() !== b.translation.trim()) add("Translations");
    if (a.romanization.trim() !== b.romanization.trim()) add("Romanization");
  };

  for (let i = 0; i < prefix; i++) comparePair(base[i], head[i]);

  const rows = base.length - prefix - suffix;
  const cols = head.length - prefix - suffix;
  if (rows > 0 && cols > 0) {
    const width = cols + 1;
    const best = new Uint16Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) {
      const bk = baseKeys[prefix + i];
      const rOff = i * width;
      const nextOff = (i + 1) * width;
      for (let j = cols - 1; j >= 0; j--) {
        best[rOff + j] =
          bk === headKeys[prefix + j]
            ? best[nextOff + j + 1] + 1
            : Math.max(best[nextOff + j], best[rOff + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (baseKeys[prefix + i] !== headKeys[prefix + j]) {
        if (best[(i + 1) * width + j] >= best[i * width + j + 1])
          unmatched(base[prefix + i++]);
        else unmatched(head[prefix + j++]);
        continue;
      }
      comparePair(base[prefix + i++], head[prefix + j++]);
    }
    while (i < rows) unmatched(base[prefix + i++]);
    while (j < cols) unmatched(head[prefix + j++]);
  } else {
    for (let i = 0; i < rows; i++) unmatched(base[prefix + i]);
    for (let j = 0; j < cols; j++) unmatched(head[prefix + j]);
  }

  for (let i = 0; i < suffix; i++)
    comparePair(base[base.length - suffix + i], head[head.length - suffix + i]);
  return EDIT_KINDS.filter((kind) => counts.has(kind)).map((kind) => ({
    kind,
    lines: counts.get(kind)!,
  }));
}
