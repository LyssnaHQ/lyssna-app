import {
  GRADES,
  REJECT_REASONS,
  type RejectReason,
  type ReviewAction,
  type ReviewSubmission,
} from "./review-api";

export const NOTE_LIMIT = 2000;

export type ReviewDecisionDraft = {
  note: string;
  outcome: ReviewAction;
  grade: 1 | 2 | 3;
  reason: RejectReason;
};

/** An unsent reply and decision, kept across restarts for the account that
 *  wrote them. The decision is kept per revision, so a resubmission starts
 *  fresh. */
export function reviewDraftKeys(
  submission: ReviewSubmission,
  account?: string | null,
) {
  const names = [
    `${submission.id}.reply`,
    `${submission.id}.decision.${submission.head_revision_id ?? "instrumental"}`,
  ];
  const [replyKey, decisionKey] = names.map((name) => {
    const shared = `lyssna:review-draft.${name}`;
    if (!account) return shared;
    const own = `lyssna:review-draft.${account}.${name}`;
    // Drafts from before accounts were told apart go to whoever opens them.
    const before = readReviewDraftText(shared);
    if (before) {
      if (!readReviewDraftText(own)) saveReviewDraftText(own, before);
      saveReviewDraftText(shared, "");
    }
    return own;
  });
  return { replyKey, decisionKey };
}

export function readReviewDraftText(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function readReviewDecisionDraft(key: string): ReviewDecisionDraft {
  let saved: Partial<ReviewDecisionDraft> | undefined;
  try {
    saved = JSON.parse(readReviewDraftText(key));
  } catch {
    // Start with the default decision.
  }
  return {
    note:
      typeof saved?.note === "string" ? saved.note.slice(0, NOTE_LIMIT) : "",
    outcome:
      saved?.outcome === "request-changes" || saved?.outcome === "reject"
        ? saved.outcome
        : "approve",
    grade: GRADES.find(([grade]) => grade === saved?.grade)?.[0] ?? 3,
    reason:
      REJECT_REASONS.find(([reason]) => reason === saved?.reason)?.[0] ??
      "low_effort",
  };
}

/** With `expected`, saves only if the draft is still that, so clearing a
 *  sent draft doesn't wipe what was typed meanwhile. */
export function saveReviewDraftText(
  key: string,
  text: string,
  expected?: string,
) {
  try {
    if (expected !== undefined && localStorage.getItem(key) !== expected)
      return;
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // The draft stays in memory while storage is unavailable.
  }
}
