/** Submissions this reviewer skipped, kept on this computer across restarts:
 *  Lyssna has no shared "skip" for reviewers. */

export const IGNORE_REASONS = [
  "Don't know the language",
  "Not interested",
  "Don't know the song",
  "Can't play it",
] as const;

export type IgnoreReason = (typeof IGNORE_REASONS)[number] | "Ignored";

const KEY = "lyssna:review-ignored";
const listeners = new Set<() => void>();
let ignored: Record<string, IgnoreReason> = load();

function load(): Record<string, IgnoreReason> {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return stored && typeof stored === "object" ? stored : {};
  } catch {
    return {};
  }
}

function save(next: Record<string, IgnoreReason>) {
  ignored = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Still ignored until the app restarts.
  }
  listeners.forEach((listener) => listener());
}

export const ignoredReviews = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  all: () => ignored,
  ignore: (id: string, reason: IgnoreReason) =>
    save({ ...ignored, [id]: reason }),
  restore(id: string) {
    const { [id]: _, ...rest } = ignored;
    save(rest);
  },
};
