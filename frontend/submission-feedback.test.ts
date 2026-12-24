import { describe, expect, it } from "vitest";
import type { LyssnaNotification } from "./lyssna-notifications";
import {
  mergeNotifications,
  notificationLabel,
  notificationSection,
} from "./submission-feedback";

const notice = (
  kind: string,
  payload: LyssnaNotification["payload"] = {},
): LyssnaNotification => ({
  id: kind,
  kind,
  payload: { submission_id: "s1", song: "Song", ...payload },
  read: false,
  created_at: "2026-12-17T00:00:00Z",
});

describe("sync feedback notifications", () => {
  it("puts replies and resubmissions under To review", () => {
    expect(notificationSection(notice("submission.reply"))).toBe("to_review");
    const resubmitted = notice("submission.edited", { resubmitted: true });
    expect(notificationSection(resubmitted)).toBe("to_review");
    expect(notificationLabel(resubmitted)).toBe("Resubmitted for review");
  });

  it("keeps decisions on your own syncs in their sections", () => {
    expect(notificationSection(notice("submission.approved"))).toBe("approved");
    expect(notificationSection(notice("submission.edited"))).toBe("other");
    expect(notificationLabel(notice("submission.edited"))).toBe(
      "Updated by a reviewer",
    );
  });

  it("leaves reviewer notices out of your own submissions", () => {
    const list = { items: [], owned: new Map() };
    expect(mergeNotifications(list, [notice("submission.reply")])).toEqual([]);
    expect(
      mergeNotifications(list, [
        notice("submission.approved", { song_id: "x" }),
      ]),
    ).toMatchObject([{ id: "s1", section: "approved", songId: "x" }]);
  });

  it("adds published songs once, and only without a submission", () => {
    const song = (song_id: string) => ({
      song_id,
      title: song_id,
      original: true,
    });
    const list = {
      items: [],
      owned: new Map(),
      published: [song("x"), song("y")],
    };
    expect(
      mergeNotifications(list, [
        notice("submission.approved", { song_id: "x" }),
      ]).map((item) => item.id),
    ).toEqual(["s1", "song:y"]);
  });
});
