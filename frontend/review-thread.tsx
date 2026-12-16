import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { UserRound } from "lucide-react";
import {
  decisionLabel,
  type ReviewComment,
  type ReviewSubmission,
  type ReviewTimelineEvent,
} from "./review-api";
import { TimestampText } from "./review-timestamps";
import { readReviewer } from "./submission-feedback";
import { ProfileName } from "./profile-name";

type Message = {
  key: string;
  body: string;
  at?: string;
  authorId?: string;
  author?: string;
  avatar?: string | null;
  decision?: string;
};

const messageTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const messageOrder = (at?: string) => (at ? Date.parse(at) || 0 : 0);
const profilePicture = (url?: string | null) =>
  url?.startsWith("https://") ? url : undefined;

function threadMessages(
  comments: ReviewComment[] | undefined,
  notes: ReviewTimelineEvent[],
  submission: ReviewSubmission,
) {
  const result: Message[] = notes.map((note, index) => ({
    key: `decision:${note.at}:${index}`,
    body: note.note ?? "",
    at: note.at,
    authorId: note.actor_id,
    author: note.actor_name,
    avatar: note.avatar_url ?? null,
    decision: note.kind,
  }));
  if (!result.length && submission.decision_note?.trim())
    result.push({
      key: "decision",
      body: submission.decision_note,
      at: submission.decided_at,
      authorId: submission.decided_by,
      decision: submission.status,
    });
  for (const comment of comments ?? [])
    result.push({
      key: `comment:${comment.id}`,
      body: comment.body,
      at: comment.created_at,
      authorId: comment.author_id,
      author: comment.author_name,
      avatar: comment.author_name ? comment.avatar_url : null,
    });
  return result.sort((a, b) => messageOrder(a.at) - messageOrder(b.at));
}

/** Decisions with their notes and comments, as one conversation. */
export function ReviewThread({
  comments,
  notes,
  submission,
  failed,
  sentId,
  seek,
}: {
  comments?: ReviewComment[];
  notes: ReviewTimelineEvent[];
  submission: ReviewSubmission;
  failed: boolean;
  sentId?: string;
  seek?: (ms: number) => void;
}) {
  const messages = useMemo(
    () => threadMessages(comments, notes, submission),
    [comments, notes, submission],
  );
  const provided = useMemo(() => {
    const profiles = new Map<string, string | null>();
    for (const { authorId, avatar } of messages) {
      if (
        authorId &&
        avatar !== undefined &&
        (!profiles.has(authorId) || avatar)
      )
        profiles.set(authorId, avatar);
    }
    return profiles;
  }, [messages]);
  const [profiles, setProfiles] = useState(
    () => new Map<string, Awaited<ReturnType<typeof readReviewer>>>(),
  );
  const sentMessage = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const missing = new Set(
      messages.flatMap(({ authorId, avatar }) =>
        authorId &&
        avatar === undefined &&
        !provided.has(authorId) &&
        !profiles.has(authorId)
          ? [authorId]
          : [],
      ),
    );
    if (!missing.size) return;
    let live = true;
    // Older comment responses and a just-posted comment may lack the
    // author's avatar.
    void Promise.all(
      [...missing].map(
        async (id) =>
          [id, await readReviewer(id).catch(() => undefined)] as const,
      ),
    ).then((results) => {
      if (live) setProfiles((current) => new Map([...current, ...results]));
    });
    return () => {
      live = false;
    };
  }, [messages, profiles, provided]);

  useLayoutEffect(() => {
    sentMessage.current?.scrollIntoView({ block: "nearest" });
  }, [sentId]);

  return (
    <>
      {messages.length > 0 && (
        <ol className="review-thread" aria-label="Review conversation">
          {messages.map(
            ({ key, body, at, author, authorId, avatar, decision }) => {
              const profile = authorId ? profiles.get(authorId) : undefined;
              const image = profilePicture(
                avatar ??
                  (authorId ? provided.get(authorId) : undefined) ??
                  profile?.avatar,
              );
              const username = author ?? profile?.username;
              const millis = at ? Date.parse(at) : NaN;
              return (
                <li
                  key={key}
                  className="review-thread-message"
                  ref={key === `comment:${sentId}` ? sentMessage : undefined}
                >
                  <span className="review-thread-avatar" aria-hidden="true">
                    <UserRound size={15} strokeWidth={1.8} />
                    {image && (
                      <img
                        key={image}
                        src={image}
                        alt=""
                        draggable={false}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                        }}
                      />
                    )}
                  </span>
                  <div className="review-thread-content">
                    <div className="review-thread-byline">
                      <strong>
                        {username ? (
                          <ProfileName user={username}>@{username}</ProfileName>
                        ) : decision ? (
                          "Reviewer"
                        ) : (
                          "Deleted user"
                        )}
                      </strong>
                      {Number.isFinite(millis) && (
                        <time className="review-meta" dateTime={at}>
                          {messageTime.format(millis)}
                        </time>
                      )}
                      {decision && (
                        <span
                          className="review-decision-label"
                          data-decision={decision}
                        >
                          {decisionLabel(decision) ?? "Review note"}
                        </span>
                      )}
                    </div>
                    <p>
                      <TimestampText body={body} seek={seek} links />
                    </p>
                  </div>
                </li>
              );
            },
          )}
        </ol>
      )}
      {failed ? (
        <p className="review-empty" role="status">
          Couldn't load the full conversation.
        </p>
      ) : comments === undefined ? (
        <p className="review-empty" role="status">
          Loading conversation…
        </p>
      ) : (
        !messages.length && <p className="review-empty">No messages yet.</p>
      )}
    </>
  );
}
