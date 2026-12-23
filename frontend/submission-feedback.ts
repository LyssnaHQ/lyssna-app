import { rpc } from "./bridge";
import type { LyssnaNotification } from "./lyssna-notifications";
import {
  decisionLabel,
  type ReviewComment,
  type ReviewSubmission,
} from "./review-api";

type Section = "to_review" | "changes_requested" | "approved" | "other";
export interface FeedbackItem {
  id: string;
  title: string;
  label: string;
  date: string;
  section: Section;
  songId?: string;
}
export interface FeedbackList {
  items: FeedbackItem[];
  owned: Map<string, ReviewSubmission>;
}
export interface FeedbackReviewer {
  username: string;
  avatar?: string;
}
interface FeedbackEvent {
  kind: string;
  comment_id?: string;
  actor_id?: string;
  actor_name?: string;
  avatar_url?: string;
  note?: string;
  at: string;
}

const changedListeners = new Set<() => void>();
export function onFeedbackChanged(listener: () => void) {
  changedListeners.add(listener);
  return () => {
    changedListeners.delete(listener);
  };
}
/** Lyrics were sent, so the submissions shown are out of date. */
export const feedbackChanged = () =>
  changedListeners.forEach((listener) => listener());

const get = <T>(path: string) =>
  rpc<T>("lyssna_review", { method: "get", path });

const selfApproved = (submission: ReviewSubmission) =>
  submission.status === "approved" &&
  submission.decided_by === submission.submitter_id;
const sectionFor = (status: string): Section =>
  status === "changes_requested" || status === "approved" ? status : "other";
const hasDecision = (submission: ReviewSubmission) =>
  submission.status === "approved" ||
  submission.status === "changes_requested" ||
  !!submission.decision_note?.trim();
/** Only an open submission takes new lyrics from the editor. */
export const takesEdits = (submission: ReviewSubmission) =>
  submission.status === "changes_requested" || submission.status === "pending";
const newestFirst = (a: FeedbackItem, b: FeedbackItem) =>
  Date.parse(b.date) - Date.parse(a.date);

export async function listFeedback(): Promise<FeedbackList> {
  const submissions = await get<ReviewSubmission[]>(
    "/v1/me/submissions?limit=200",
  );
  return {
    items: submissions
      .filter(
        (submission) => !selfApproved(submission) && hasDecision(submission),
      )
      .map((submission) => ({
        id: submission.id,
        title: submission.song_title,
        label: decisionLabel(submission.status) ?? "Reviewer note",
        date: submission.decided_at ?? submission.submitted_at,
        section: sectionFor(submission.status),
        songId: submission.song_id,
      }))
      .sort(newestFirst),
    owned: new Map(
      submissions.map((submission) => [submission.id, submission]),
    ),
  };
}

const LABELS = new Map([
  ["submission.approved", "Approved"],
  ["submission.rejected", "Rejected"],
  ["submission.changes_requested", "Changes requested"],
  ["submission.edited", "Updated by a reviewer"],
  ["submission.comment", "Reviewer comment"],
  ["submission.reply", "Submission reply"],
  ["submission.reverted", "Reverted"],
  ["submission.replaced", "Replaced"],
  ["link_proposal.approved", "Link proposal approved"],
  ["link_proposal.rejected", "Link proposal rejected"],
  ["tier.changed", "Lyssna tier changed"],
]);
export const notificationLabel = (notification: LyssnaNotification) =>
  notification.kind === "submission.edited" && notification.payload?.resubmitted
    ? "Resubmitted for review"
    : (LABELS.get(notification.kind) ?? "Lyssna update");

/** About someone else's submission that this account reviews. */
export const isReviewerNotification = (notification: LyssnaNotification) =>
  notification.kind === "submission.reply" ||
  (notification.kind === "submission.edited" &&
    notification.payload?.resubmitted === true);

const submissionNotice = (notification: LyssnaNotification) =>
  notification.kind.startsWith("submission.") &&
  !isReviewerNotification(notification);

export function notificationSection(
  notification: LyssnaNotification,
  list?: FeedbackList,
): Section {
  const id = notification.payload?.submission_id;
  if (id && isReviewerNotification(notification)) return "to_review";
  if (!id || !submissionNotice(notification)) return "other";
  const submission = list?.owned.get(id);
  if (submission && selfApproved(submission)) return "other";
  return sectionFor(
    submission?.status ?? notification.kind.slice("submission.".length),
  );
}

/** Submissions a notification is about join the list, so a decision shows
 *  even before the submissions list catches up. */
export function mergeNotifications(
  list: FeedbackList,
  notifications: readonly LyssnaNotification[],
) {
  const items = new Map(list.items.map((item) => [item.id, item]));
  for (const notification of notifications) {
    const id = notification.payload?.submission_id;
    if (!id || !submissionNotice(notification)) continue;
    const submission = list.owned.get(id);
    const existing = items.get(id);
    if (
      existing &&
      Date.parse(existing.date) >= Date.parse(notification.created_at)
    )
      continue;
    items.set(id, {
      id,
      title:
        submission?.song_title || notification.payload?.song || "Submission",
      label:
        (submission && !selfApproved(submission)
          ? decisionLabel(submission.status)
          : undefined) ??
        existing?.label ??
        notificationLabel(notification),
      date: notification.created_at,
      section: notificationSection(notification, list),
      songId: submission?.song_id ?? notification.payload?.song_id,
    });
  }
  return [...items.values()].sort(newestFirst);
}

function reviewer(
  username: unknown,
  avatar: unknown,
): FeedbackReviewer | undefined {
  if (typeof username !== "string" || !username.trim()) return;
  return {
    username: username.trim(),
    avatar:
      typeof avatar === "string" && avatar.startsWith("https://")
        ? avatar
        : undefined,
  };
}

export async function readFeedback(id: string, account: string) {
  const path = `/v1/submissions/${encodeURIComponent(id)}`;
  const submission = await get<ReviewSubmission>(path);
  if (submission.submitter_id !== account)
    throw new Error("This submission belongs to another Lyssna account.");
  const note = submission.decision_note?.trim();
  // Changes requested keeps its note on the submission and the reviewer on
  // the timeline.
  const [events, comments] = await Promise.all([
    note && !submission.decided_by
      ? get<{ events: FeedbackEvent[] }>(`${path}/timeline`)
          .then((value) => value.events)
          .catch(() => undefined)
      : Promise.resolve(undefined),
    get<ReviewComment[]>(`${path}/comments`),
  ]);
  const decision = note
    ? [...(events ?? [])]
        .reverse()
        .find(
          (event) =>
            ["changes_requested", "approved", "rejected"].includes(
              event.kind,
            ) && event.note?.trim() === note,
        )
    : undefined;
  return {
    submission,
    comments,
    reviewer: reviewer(decision?.actor_name, decision?.avatar_url),
    reviewerId: decision ? decision.actor_id : submission.decided_by,
  };
}

export async function readReviewer(id: string) {
  const profile = await get<{
    username?: unknown;
    avatar_url?: unknown;
  } | null>(`/v1/users/${encodeURIComponent(id)}`).catch(() => null);
  return reviewer(profile?.username, profile?.avatar_url);
}
