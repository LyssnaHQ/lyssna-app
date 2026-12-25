import { rpc } from "./bridge";
import {
  alignmentFromApi,
  linesToApi,
  type CreatorLine,
  type GeniusAlignment,
  type GeniusKind,
} from "./ttml-creator-model";
import type { Track } from "./types";
import { learnVoiceColors, type VoiceColorAnswer } from "./voice-suggestions";

/** What the app answers when no one is signed in to Lyssna. */
export const GENIUS_SIGN_IN = __LYSSNA_WEB__
  ? "Sign in to Lyssna to use Genius"
  : "Sign in to Lyssna in Settings to use Genius";

export interface GeniusLyrics {
  song: { id: number; url: string; title: string; artist: string };
  /** Italic as U+E000…U+E001 and bold as U+E002…U+E003. */
  text: string;
  unknown_sections: string[];
  /** Stored colours of the singers it names. */
  voice_colors?: VoiceColorAnswer;
}

export type GeniusLink = { id: number } | { url: string };

/** A Genius lyrics page or song ID as typed; undefined for anything else. */
export function parseGeniusLink(text: string): GeniusLink | undefined {
  const value = text.trim();
  const id =
    /^(?:https?:\/\/(?:www\.)?genius\.com\/songs\/)?([1-9]\d{0,14})\/?$/i.exec(
      value,
    )?.[1];
  if (id) return { id: Number(id) };
  const slug =
    /^https?:\/\/(?:www\.)?genius\.com\/([^/?#]+-lyrics)\/?(?:[?#].*)?$/i.exec(
      value,
    )?.[1];
  return slug ? { url: `https://genius.com/${slug}` } : undefined;
}
export const geniusPageUrl = (link: GeniusLink) =>
  "url" in link ? link.url : `https://genius.com/songs/${link.id}`;

// Only for songs without an ISRC; Lyssna keeps everyone else's.
const LINKS_KEY = "lyssna.genius-links";
const MAX_LINKS = 200;
type SavedLink = [uri: string, link: GeniusLink];
function localLinks(): SavedLink[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LINKS_KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((entry): entry is SavedLink => Array.isArray(entry))
      : [];
  } catch {
    return [];
  }
}
export const localLink = (uri: string) =>
  localLinks().find(([saved]) => saved === uri)?.[1];
const keepLinks = (links: SavedLink[]) =>
  localStorage.setItem(LINKS_KEY, JSON.stringify(links.slice(0, MAX_LINKS)));
export const saveLocalLink = (uri: string, link: GeniusLink) =>
  keepLinks([[uri, link], ...localLinks().filter(([saved]) => saved !== uri)]);
export const forgetLocalLink = (uri: string) =>
  keepLinks(localLinks().filter(([saved]) => saved !== uri));

/** A song's lyrics from Genius, through Lyssna as the signed-in user. */
export const geniusLyrics = (track: Track) =>
  rpc<GeniusLyrics>("genius_lyrics", { track, link: localLink(track.uri) }).then((lyrics) => {
    learnVoiceColors(lyrics.voice_colors);
    return lyrics;
  });

export interface GeniusPage {
  id?: number;
  url?: string;
}
interface GeniusAnswer extends GeniusAlignment {
  genius_song?: GeniusPage;
  voice_colors?: VoiceColorAnswer;
}

export interface AlignRequest {
  mode: GeniusKind | "draft";
  /** Genius's styled text from an earlier answer, so the song isn't looked up again. */
  genius_text?: string;
  main_artist?: string;
  lines?: CreatorLine[];
  /** The draft before a change was applied; asks only for the review. */
  before?: CreatorLine[];
  /** Sections only: the share of words that must line up for any to be placed. */
  min_coverage?: number;
}

/** Lyssna reads whole line times only, so one still being tapped stays here. */
const closed = (line: CreatorLine): CreatorLine =>
  line.lineTiming && line.lineTiming.end === undefined
    ? { ...line, lineTiming: undefined }
    : line;

/** Genius's sections, lyrics fixes or a fresh draft, lined up with the
 *  draft by Lyssna. Without `genius_text` the song is looked up first and
 *  `genius_song` names its page. */
export const geniusAlign = (track: Track, request: AlignRequest) =>
  rpc<GeniusAnswer>("genius_align", {
    track,
    link: localLink(track.uri),
    request: {
      ...request,
      ...(request.lines && { lines: linesToApi(request.lines.map(closed)) }),
      ...(request.before && { before: linesToApi(request.before.map(closed)) }),
    },
  }).then((answer) => {
    learnVoiceColors(answer.voice_colors);
    const aligned = alignmentFromApi(answer);
    // Lyssna's answer leaves out what only the editor knows about a line.
    const directed = (line: CreatorLine, from?: number) => {
      const own = request.lines?.[from ?? -1];
      const tapped = own?.lineTiming && own.lineTiming.end === undefined;
      return own?.direction || tapped
        ? {
            ...line,
            ...(own.direction && { direction: own.direction }),
            ...(tapped && { lineTiming: own.lineTiming }),
          }
        : line;
    };
    return {
      ...aligned,
      lines: aligned.lines.map((line, at) =>
        directed(line, aligned.sources?.[at]),
      ),
      changes: aligned.changes && {
        ...aligned.changes,
        differs: aligned.changes.differs?.map((each) =>
          each.fixed
            ? { ...each, fixed: directed(each.fixed, each.line) }
            : each,
        ),
      },
      genius_song: answer.genius_song,
    };
  });

/** Wording for a failed Genius request: a sign-in or wait on its own,
 *  anything else after what couldn't be had. */
export function geniusFailure(what: string, error: unknown) {
  const text = String(error);
  return text === GENIUS_SIGN_IN || text.startsWith("Too many Genius requests")
    ? text
    : `Couldn't get ${what} from Genius: ${text}`;
}
