import { useSyncExternalStore } from "react";
import type { WrappedStory } from "./wrapped";

type Session = { account: string; index: number };

let session: Session | undefined;
let left = false;
const listeners = new Set<() => void>();

const setLeft = (value: boolean) => {
  if (left === value) return;
  left = value;
  listeners.forEach((listener) => listener());
};

/** Where this account last was in its Wrapped, for a run that was left. */
export function openWrapped(account: string) {
  if (session?.account !== account) session = { account, index: 0 };
  setLeft(false);
  return session;
}

/** The view went away without being closed. The first story has nothing to
 * come back to. */
export function leaveWrapped() {
  setLeft(!!session && session.index > 0);
}

export function endWrapped() {
  session = undefined;
  setLeft(false);
}

export function useWrappedLeft(account?: string) {
  const waiting = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => left,
  );
  return waiting && session?.account === account;
}

const answerKey = (account: string) => `lyssna.wrapped-age.${account}`;

/** Only the listening age guess is kept: its answer is the year's, not a game
 * to play again. */
const ageRecap = (story?: WrappedStory) =>
  story?.quiz && /^listening-age(?:-|$)/i.test(story.id)
    ? JSON.stringify([
        story.id,
        story.quiz.before,
        story.quiz.after,
        story.quiz.answer,
        story.quiz.choices.map((choice) => choice.text),
      ])
    : undefined;

export function savedAnswer(account: string, story?: WrappedStory) {
  const recap = ageRecap(story);
  if (!recap) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(answerKey(account)) ?? "{}");
    return saved.recap === recap && story?.quiz?.choices[saved.answer]
      ? (saved.answer as number)
      : null;
  } catch {
    return null;
  }
}

export function saveAnswer(
  account: string,
  story: WrappedStory,
  answer: number,
) {
  const recap = ageRecap(story);
  if (!recap) return;
  try {
    localStorage.setItem(answerKey(account), JSON.stringify({ recap, answer }));
  } catch {
    // Without storage the answer lasts for this visit.
  }
}
