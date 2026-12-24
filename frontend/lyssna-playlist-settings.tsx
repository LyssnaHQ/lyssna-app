import { ListMusic, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useActingAs } from "./acting-as";
import {
  changePlaylist,
  lyssnaPlaylistName,
  matchingPlaylists,
  minimumShare,
  parsePlaylistId,
  PLAYLIST_KINDS,
  playlistOrders,
  playlistRunning,
  readPlaylist,
  refreshPlaylist,
  unlinkPlaylist,
  usePlaylistChanges,
  withReviews,
  type PlaylistAccount,
  type PlaylistKind,
  type PlaylistOrder,
  type PlaylistResult,
  type PlaylistSchedule,
} from "./lyssna-playlists";
import { canReview } from "./review-api";
import { SettingRow, Toggle } from "./setting-row";

const ABOUT: Record<PlaylistKind, string> = {
  submissions: "Your own syncs and the edits you're credited for.",
  contributions: "Edits you're credited for on other people's syncs.",
  reviewed: "Other people's syncs you approved.",
  combined: "Your credited edits and the syncs you approved.",
};
const KEYWORDS = "lyssna playlist sync submissions contributions reviewed";

const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function LyssnaPlaylistSettings({
  account,
  onPlaylist,
}: {
  account: PlaylistAccount;
  onPlaylist: (id: string) => void;
}) {
  usePlaylistChanges();
  const acting = useActingAs();
  const [selected, setSelected] = useState<PlaylistKind>("submissions");
  const [link, setLink] = useState("");
  const [unlinking, setUnlinking] = useState(false);
  const [result, setResult] = useState<
    PlaylistResult & { kind: PlaylistKind }
  >();
  const reviewer = canReview(account.role);
  const kind = !reviewer && withReviews(selected) ? "submissions" : selected;
  const prefs = readPlaylist(account.id, kind);
  const busy = playlistRunning(account.id, kind);
  const matches = prefs.id ? [] : matchingPlaylists(account.username, kind);
  const found = matches.length === 1 ? matches[0] : undefined;
  const typed = parsePlaylistId(link);
  const target = typed ?? (link.trim() ? undefined : found?.id);

  const refresh = async (from?: string) => {
    setResult(undefined);
    setUnlinking(false);
    const next = await refreshPlaylist(account, kind, from);
    if (next.tone !== "error") setLink("");
    setResult({ ...next, kind });
  };
  const change = (patch: Parameters<typeof changePlaylist>[2]) => {
    changePlaylist(account.id, kind, patch);
    if (!patch.schedule) void refresh();
  };
  const outcome = result?.kind === kind ? result : undefined;
  const status = busy
    ? "Updating the playlist…"
    : (outcome?.message ??
      (prefs.id
        ? `${prefs.count === undefined ? "Linked" : prefs.count === 1 ? "1 song" : `${prefs.count} songs`}${prefs.lastRun ? ` · refreshed ${when.format(prefs.lastRun)}` : ""}`
        : found
          ? "You already have this playlist. Link it to keep its songs and cover up to date here."
          : matches.length
            ? "Several of your playlists have this name. Paste the link of the one to use."
            : "Create it, or paste the link of a playlist you own. Songs you add to it yourself stay."));
  const help = (
    <span
      className={
        outcome && !busy ? `lyssna-playlist-${outcome.tone}` : undefined
      }
      role="status"
    >
      {status}
    </span>
  );

  return (
    <>
      <SettingRow
        settingId="lyssna-playlists"
        label="Lyssna playlists"
        help={ABOUT[kind]}
        keywords={KEYWORDS}
        unavailable={
          acting ? "Stop acting as another account to use this." : undefined
        }
      >
        <select
          className="settings-select"
          aria-label="Lyssna playlist"
          value={kind}
          disabled={!!acting}
          onChange={(event) => {
            setSelected(event.target.value as PlaylistKind);
            setLink("");
            setUnlinking(false);
          }}
        >
          {(Object.entries(PLAYLIST_KINDS) as [PlaylistKind, string][])
            .filter(([value]) => reviewer || !withReviews(value))
            .map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
        </select>
      </SettingRow>
      {acting ? null : prefs.id ? (
        <>
          <SettingRow
            label={lyssnaPlaylistName(account.username, kind)}
            help={help}
            keywords={KEYWORDS}
          >
            <div className="inline-actions">
              <button
                className="pill outline"
                onClick={() => prefs.id && onPlaylist(prefs.id)}
              >
                Open
              </button>
              <button
                className="pill outline"
                disabled={busy}
                title="The playlist stays in Spotify"
                onBlur={() => setUnlinking(false)}
                onClick={() => {
                  if (!unlinking) return setUnlinking(true);
                  setUnlinking(false);
                  setResult(undefined);
                  unlinkPlaylist(account.id, kind);
                }}
              >
                {unlinking ? "Click again to unlink" : "Unlink"}
              </button>
              <button
                className="pill"
                disabled={busy}
                onClick={() => void refresh()}
              >
                <RefreshCw size={14} />
                {busy ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </SettingRow>
          <SettingRow label="Playlist order" keywords={KEYWORDS}>
            <select
              className="settings-select"
              aria-label="Playlist order"
              value={prefs.order}
              disabled={busy}
              onChange={(event) =>
                change({ order: event.target.value as PlaylistOrder })
              }
            >
              {playlistOrders(kind).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </SettingRow>
          {kind !== "reviewed" && (
            <SettingRow
              label="Include minor contributions"
              help={
                kind === "submissions"
                  ? `Songs under ${minimumShare(kind)}% credit, and syncs still waiting for review.`
                  : `Edits under ${minimumShare(kind)}% credit.`
              }
              keywords={KEYWORDS}
            >
              <Toggle
                label="Include minor contributions"
                checked={prefs.includeMinor}
                disabled={busy}
                onChange={(includeMinor) => change({ includeMinor })}
              />
            </SettingRow>
          )}
          <SettingRow
            label="Refresh playlist"
            help={
              prefs.schedule === "manual"
                ? "Only when you press Refresh."
                : prefs.schedule !== "upload"
                  ? "A refresh missed while Lyssna was closed runs when it opens."
                  : kind === "submissions"
                    ? "When Lyssna opens, after you submit and after a review."
                    : kind === "reviewed"
                      ? "After you approve someone's sync."
                      : "After you submit and after an approval."
            }
            keywords={KEYWORDS}
          >
            <select
              className="settings-select"
              aria-label="Refresh playlist"
              value={prefs.schedule}
              disabled={busy}
              onChange={(event) =>
                change({ schedule: event.target.value as PlaylistSchedule })
              }
            >
              <option value="upload">
                {kind === "reviewed"
                  ? "On approval"
                  : withReviews(kind)
                    ? "On submit or approval"
                    : "On submit"}
              </option>
              <option value="6">Every 6 hours</option>
              <option value="12">Every 12 hours</option>
              <option value="24">Every day</option>
              <option value="72">Every 3 days</option>
              <option value="168">Every week</option>
              <option value="manual">Manually</option>
            </select>
          </SettingRow>
        </>
      ) : (
        <SettingRow
          label={lyssnaPlaylistName(account.username, kind)}
          stacked
          help={help}
          keywords={KEYWORDS}
        >
          <form
            className="lyssna-playlist-link"
            onSubmit={(event) => {
              event.preventDefault();
              if (target || !(link.trim() || matches.length))
                void refresh(target);
            }}
          >
            <input
              type="text"
              aria-label="Spotify playlist link"
              placeholder="Spotify playlist link"
              autoComplete="off"
              spellCheck={false}
              value={link}
              disabled={busy}
              onChange={(event) => setLink(event.target.value)}
            />
            <button
              className="pill"
              disabled={
                busy || (!target && (!!link.trim() || matches.length > 0))
              }
            >
              <ListMusic size={14} />
              {busy
                ? "Working…"
                : link.trim() || matches.length
                  ? "Link playlist"
                  : "Create playlist"}
            </button>
          </form>
        </SettingRow>
      )}
    </>
  );
}
