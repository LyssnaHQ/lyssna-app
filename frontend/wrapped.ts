import { rpc } from "./bridge";

export type WrappedLine = { text: string; size: number };
export type WrappedFact = { name: string; value: number };
export type WrappedSong = {
  uri: string;
  title: string;
  artists: string;
  image?: string;
};
export type WrappedPicture = { url: string; alt?: string };
export type WrappedStory = {
  id: string;
  label: string;
  background?: string;
  accent?: string;
  number?: number;
  summary?: string;
  lines: WrappedLine[];
  facts: WrappedFact[];
  songs: WrappedSong[];
  pictures: WrappedPicture[];
};
export type Wrapped = { stories: WrappedStory[] };

let loading: Promise<Wrapped> | null = null;

/** One fetch per run: Wrapped doesn't change while Lyssna is open. */
export const loadWrapped = (account: string) => {
  if (!loading || loadingFor !== account) {
    loadingFor = account;
    loading = rpc<Wrapped | null>("wrapped").then(
      (wrapped) => ({ stories: wrapped?.stories ?? [] }),
      (error) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading;
};
let loadingFor = "";

const humanise = (name: string) => {
  const words = name.replace(/([A-Z])/g, " $1").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The big number a story is built around, with what it counts. */
export function storyHero(story: WrappedStory) {
  if (story.number != null)
    return { value: story.number.toLocaleString(), label: "" };
  const fact = story.facts.find(
    (fact) => Number.isInteger(fact.value) && !/input$/i.test(fact.name),
  );
  return fact
    ? { value: fact.value.toLocaleString(), label: humanise(fact.name) }
    : null;
}

export function lineKind(size: number) {
  if (size >= 1 && size <= 3) return "headline";
  if (size === 4 || size === 17) return "title";
  if (size === 5 || size === 7 || size === 10) return "detail";
  return "body";
}
