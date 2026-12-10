import { geniusAlign } from "./genius";
import type { CreatorLine } from "./ttml-creator-model";
import type { Track } from "./types";

export function youtubeMusicUploadBlock(track?: Track) {
  if (
    track?.uri.startsWith("ytm:track:") &&
    track.ytm_video_type &&
    track.ytm_video_type !== "UNKNOWN" &&
    track.ytm_video_type !== "MUSIC_AUDIO"
  ) {
    return "Switch to the Song version in YouTube Music to submit this sync.";
  }
}

export async function sectionsForUpload(lines: CreatorLine[], track: Track) {
  if (lines.some((line) => line.part?.trim())) return lines;
  const found = await geniusAlign(track, {
    mode: "sections",
    lines,
    min_coverage: 0.5,
  }).catch(
    () => undefined,
  );
  const tagged = found?.changed ? found.lines : undefined;
  if (!tagged || tagged.length !== lines.length) return lines;
  return lines.map((line, index) => {
    const part = tagged[index]?.part;
    return part ? { ...line, part } : line;
  });
}
