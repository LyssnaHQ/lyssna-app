import { joinHyphenated, type CreatorLine } from "./ttml-creator-model";
import { loadDraft, type DraftReview } from "./ttml-saves";
import { applyVoicePalette } from "./voice-palette";

const serialized = new WeakMap<CreatorLine, string>();
const serializedLine = (line: CreatorLine) => {
  let text = serialized.get(line);
  if (text === undefined) {
    text = JSON.stringify(line);
    serialized.set(line, text);
  }
  return text;
};
export const sameLines = (a: CreatorLine[], b: CreatorLine[]) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (line, index) =>
        line === b[index] || serializedLine(line) === serializedLine(b[index]),
    ));

export const openedLines = ({ sent, colors }: DraftReview) =>
  colors ? applyVoicePalette(joinHyphenated(sent), new Map(colors)) : sent;

/** Whether the song's saved draft corrects this version of a submission. */
export function hasUnsentCorrections(
  uri: string,
  id: string,
  revision?: string,
) {
  const draft = loadDraft(uri);
  const review = draft?.review;
  if (!draft || review?.id !== id || review.revision !== revision) return false;
  return (
    !sameLines(draft.lines, openedLines(review)) ||
    JSON.stringify(draft.metadata) !== JSON.stringify(review.metadata)
  );
}
