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

/** A song's lyrics from Genius, through Lyssna as the signed-in user. */
export const geniusLyrics = (track: Track) =>
  rpc<GeniusLyrics>("genius_lyrics", { track }).then((lyrics) => {
    learnVoiceColors(lyrics.voice_colors);
    return lyrics;
  });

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

/** Genius's sections, lyrics fixes or a fresh draft, lined up with the
 *  draft by Lyssna. Without `genius_text` the track's title and artist find
 *  the song. */
export const geniusAlign = (track: Track, request: AlignRequest) =>
  rpc<GeniusAlignment & { voice_colors?: VoiceColorAnswer }>("genius_align", {
    track,
    request: {
      ...request,
      ...(request.lines && { lines: linesToApi(request.lines) }),
      ...(request.before && { before: linesToApi(request.before) }),
    },
  }).then((answer) => {
    learnVoiceColors(answer.voice_colors);
    return alignmentFromApi(answer);
  });

/** Wording for a failed Genius request: a sign-in or wait on its own,
 *  anything else after what couldn't be had. */
export function geniusFailure(what: string, error: unknown) {
  const text = String(error);
  return text === GENIUS_SIGN_IN || text.startsWith("Too many Genius requests")
    ? text
    : `Couldn't get ${what} from Genius: ${text}`;
}
