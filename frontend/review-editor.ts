import type { ReviewSubmission } from "./review-api";

export interface ReviewOpen {
  submission: ReviewSubmission;
  uri: string;
  isrc?: string;
  /** The metadata lookup for a review with only a legacy Spotify link. */
  spotifyUri?: string;
  /** The linked video's timing shift from the submission. */
  offsetMs?: number;
  ttml: string;
  /** Your own submission, opened to make a reviewer's requested changes. */
  own?: boolean;
  /** Where to start once it loads, such as a time a reviewer pointed at. */
  positionMs?: number;
}

/** The submission loaded in the TTML Creator, as the review sidebar sees it. */
export interface ReviewDraft {
  id: string;
  /** Differs from the submission, stored singer colours included. */
  changed: boolean;
  /** Has corrections someone made by hand. */
  edited: boolean;
  uploadBlock?: string;
  checkUpload(): Promise<void>;
  /** Saves the editor's lyrics to the submission, which stays open. Answers
   *  the new version. */
  save(): Promise<string>;
}

import type { ReviewQuote } from "./review-quotes";

export type { ReviewQuote };
/** The open review that right-clicked lyrics quote into. */
export interface ReviewQuoteContext {
  uri: string;
  comment(quote: ReviewQuote): void;
}

// The review sidebar and the TTML Creator mount and unmount independently.
let request: ReviewOpen | undefined;
let quoteContext: ReviewQuoteContext | undefined;
let draft: ReviewDraft | undefined;
const listeners = new Set<() => void>();
const decidedListeners = new Set<(id: string) => void>();
const update = () => listeners.forEach((listener) => listener());

export const reviewEditor = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  request: () => request,
  draft: () => draft,
  quoteContext: () => quoteContext,
  registerQuoteContext(context: ReviewQuoteContext) {
    quoteContext = context;
    update();
    return () => {
      if (quoteContext !== context) return;
      quoteContext = undefined;
      update();
    };
  },
  open(next: ReviewOpen) {
    request = next;
    update();
  },
  cancel(expected = request) {
    if (!request || request !== expected) return;
    request = undefined;
    update();
  },
  onDecided(listener: (id: string) => void) {
    decidedListeners.add(listener);
    return () => {
      decidedListeners.delete(listener);
    };
  },
  decided(id: string) {
    decidedListeners.forEach((listener) => listener(id));
  },
  publish(next?: ReviewDraft) {
    if (draft === next) return;
    draft = next;
    update();
  },
};
