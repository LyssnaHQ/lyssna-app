import { actingAs } from "./acting-as";
import { rpc } from "./bridge";
import { syllableGuide } from "./syllable-guide";
import { dictionaryKey, sharedWord } from "./ttml-syllables";

export const menuWord = (text: string) => sharedWord(dictionaryKey(text));
export const hasEntry = (word: string) => syllableGuide().dictionary.has(word);

export async function saveSplit(word: string, parts: string[], note = "") {
  const profile = await rpc<{ role?: string } | null>("lyssna_account");
  if (actingAs() || (profile?.role !== "moderator" && profile?.role !== "admin"))
    throw new Error("Check your staff access before saving.");
  await rpc("lyssna_review", {
    method: "put",
    path: `/v1/admin/syllables/words/${word}`,
    body: { parts, note: note.trim() || undefined },
  });
  // Use the acknowledged edit while the next guide version propagates.
  const lengths = parts.slice(0, -1).map((part) => part.length);
  syllableGuide().dictionary.set(
    word,
    lengths.length > 1 ? lengths : (lengths[0] ?? 0),
  );
}
