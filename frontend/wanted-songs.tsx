import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Link2,
  Star,
} from "lucide-react";
import { rpc } from "./bridge";
import { watchLyssna } from "./review-lock";
import { SidebarGroup } from "./sidebar-group";
import {
  listedTrack,
  SidebarSong,
  SongSkeleton,
  type ListedSong,
  type SongActions,
} from "./sidebar-song";

interface Claim {
  id: string;
  title: string;
  user: { id: string; username: string };
  expires_at: string;
}
interface WantedSong extends ListedSong {
  /** The recording's ISRC. */
  key: string;
  requests: number;
  listeners: number;
  claim?: Claim;
  submission?: { id: string; status: string };
  reserved?: { reason: string };
  high_quality: boolean;
}
interface WantedPage {
  pools: { pool: number; items: WantedSong[]; total: number }[];
  me?: { id: string; claims: Claim[]; claim_limit: number; can_mark: boolean };
}

const POOLS: [string, string][] = [
  ["Requested", "People asked for these and they have no lyrics."],
  ["No timing", "Apple Music has no timed lyrics for these."],
  ["Line sync", "Apple Music only times these line by line."],
  ["Word sync", "Apple Music times each word, but yours can be better."],
  ["High quality", "Word syncs reviewers marked as good enough."],
];
const MARKED = 4;
const PAGE = 30;
const FRESH_MS = 15_000;

const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
export function timeLeft(until: string, now = Date.now()) {
  const minutes = Math.ceil((Date.parse(until) - now) / 60_000);
  if (minutes <= 0) return "Ending";
  return minutes < 60
    ? `${minutes}m left`
    : `${Math.floor(minutes / 60)}h left`;
}
export function wantedTrackUri(text: string) {
  const id =
    /^(?:spotify:track:|https:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)?([A-Za-z0-9]{22})(?:[/?#].*)?$/i.exec(
      text.trim(),
    )?.[1];
  return id && `spotify:track:${id}`;
}

const change = (
  method: "post" | "put" | "delete",
  path: string,
  body?: object,
) =>
  rpc<Claim | null>("lyssna_review", {
    method,
    path: `/v1/sync-queue/${path}`,
    body,
  });

/** Picks which kind of wanted song is listed. */
function WantedKind({
  choice,
  total,
  canMark,
  onChoice,
}: {
  choice: number;
  total?: number;
  /** Reviewers also see what they marked as good enough. */
  canMark: boolean;
  onChoice: (at: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  const [name, about] = POOLS[choice];
  return (
    <div
      className="wanted-kind"
      ref={root}
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          return close();
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const rows = [
          ...root.current!.querySelectorAll<HTMLElement>(
            '[role="menuitemradio"]',
          ),
        ];
        const at = rows.indexOf(document.activeElement as HTMLElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        rows[(at + step + rows.length) % rows.length].focus();
      }}
    >
      <button
        type="button"
        ref={button}
        className="wanted-kind-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Show: ${name}`}
        title={about}
        onClick={() => setOpen(!open)}
      >
        <span>{name}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {total !== undefined && (
        <small>
          <span>{plural(total, "song")}</span>
        </small>
      )}
      {open && (
        <div className="sort-menu wanted-kind-menu" role="menu">
          {POOLS.map(
            ([name, about], at) =>
              (at !== MARKED || canMark || choice === MARKED) && (
                <button
                  type="button"
                  key={name}
                  role="menuitemradio"
                  aria-checked={choice === at}
                  aria-label={name}
                  onClick={() => {
                    close();
                    if (choice !== at) onChoice(at);
                  }}
                >
                  <span>
                    <strong>{name}</strong>
                    <small>{about}</small>
                  </span>
                  {choice === at && <Check size={16} aria-hidden="true" />}
                </button>
              ),
          )}
        </div>
      )}
    </div>
  );
}

/** Songs that still need lyrics, and the ones this person has claimed. */
export function WantedSongs({
  active,
  revision,
  onPlay,
  onOpen,
}: SongActions & { active: boolean; revision: number }) {
  const [choice, setChoice] = useState(0);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<WantedPage>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [generation, setGeneration] = useState(0);
  const loadedAt = useRef(0);
  const request = useRef(0);
  const refresh = useCallback(() => setGeneration((count) => count + 1), []);
  const pool = Math.min(choice, MARKED - 1);

  useEffect(() => {
    if (!active) return;
    const current = ++request.current;
    setLoading(true);
    setLoadError("");
    rpc<WantedPage>("lyssna_review", {
      method: "get",
      path: `/v1/sync-queue?pool=${pool}&offset=${offset}&limit=${PAGE}${choice === MARKED ? "&hidden=true" : ""}`,
    })
      .then(
        (next) => {
          if (current !== request.current) return;
          loadedAt.current = Date.now();
          setData(next);
        },
        (why) => current === request.current && setLoadError(String(why)),
      )
      .finally(() => current === request.current && setLoading(false));
    return () => {
      request.current++;
    };
  }, [active, pool, choice, offset, generation, revision]);

  // Others claim and finish songs meanwhile, at most one reload per spell.
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const stop = watchLyssna("/v1/sync-queue/events", () => {
      timer ??= window.setTimeout(
        () => {
          timer = undefined;
          refresh();
        },
        Math.max(1_500, loadedAt.current + FRESH_MS - Date.now()),
      );
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [active, refresh]);

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active, data]);
  const me = data?.me;
  const running = (claim?: Claim) =>
    claim && Date.parse(claim.expires_at) > now ? claim : undefined;
  const claims = me?.claims.filter((claim) => running(claim)) ?? [];
  const full = !!me && me.claim_limit >= 0 && claims.length >= me.claim_limit;
  const page = data?.pools.find((each) => each.pool === pool);

  const run = async (action: () => Promise<string | void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice((await action()) ?? "");
    } catch (why) {
      setError(why instanceof Error ? why.message : String(why));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const claim = (isrc: string) =>
    run(async () => {
      const made = await change("post", "claims", { isrc });
      if (made) return `${made.title} is yours for the next 24 hours.`;
    });
  const fromLink = (action: "claim" | "ask") =>
    run(async () => {
      const uri = wantedTrackUri(link);
      if (!uri) throw new Error("Paste a link to a song on Spotify.");
      const track = await listedTrack(uri);
      if (!track) throw new Error("Couldn't find that song on Spotify.");
      let done: string;
      if (action === "ask") {
        const asked = await rpc<number>("lyssna_request_lyrics", { track });
        done = `Asked for ${track.name}. ${plural(asked, "request")} so far.`;
      } else {
        if (!track.isrc)
          throw new Error("Spotify has no recording code for this song.");
        await change("post", "claims", { isrc: track.isrc });
        done = `${track.name} is yours for the next 24 hours.`;
      }
      setLink("");
      return done;
    });
  const release = (held: Claim) => (
    <button
      type="button"
      className="review-icon saved"
      disabled={busy}
      title="Let this song go"
      aria-label={`Let go of ${held.title}`}
      onClick={() =>
        void run(async () => {
          await change("delete", `claims/${held.id}`);
        })
      }
    >
      <BookmarkCheck size={17} />
    </button>
  );

  return (
    <div className="sidebar-tab" hidden={!active}>
      {me && claims.length > 0 && (
        <SidebarGroup
          title="Your claims"
          count={claims.length}
          note={
            me.claim_limit >= 0
              ? `You can hold ${plural(me.claim_limit, "song")} at once.`
              : undefined
          }
        >
          <ul className="review-list wanted-claims">
            {claims.map((held) => (
              <li key={held.id}>
                <strong title={held.title}>{held.title}</strong>
                <small>{timeLeft(held.expires_at, now)}</small>
                {release(held)}
              </li>
            ))}
          </ul>
        </SidebarGroup>
      )}
      <form
        className="wanted-link"
        onSubmit={(event) => {
          event.preventDefault();
          if (link.trim()) void fromLink("ask");
        }}
      >
        <label>
          <Link2 size={15} aria-hidden="true" />
          <input
            aria-label="Spotify song link"
            placeholder="Paste a Spotify song link"
            value={link}
            readOnly={busy}
            onChange={(event) => {
              setLink(event.target.value);
              setError("");
              setNotice("");
            }}
          />
        </label>
        {link.trim() && (
          <>
            <button
              type="submit"
              disabled={busy}
              title="Ask someone to sync this song"
            >
              <span>Ask for lyrics</span>
            </button>
            <button
              type="button"
              disabled={busy || !me || full}
              title={
                full
                  ? "You can't claim any more songs yet"
                  : "Keep this song for yourself for 24 hours"
              }
              onClick={() => void fromLink("claim")}
            >
              <span>Claim it</span>
            </button>
          </>
        )}
      </form>
      {notice && (
        <p className="review-empty" role="status">
          {notice}
        </p>
      )}
      {(error || loadError) && (
        <p className="review-empty wanted-error" role="alert">
          {error || loadError}
        </p>
      )}
      <WantedKind
        choice={choice}
        total={page?.total}
        canMark={!!me?.can_mark}
        onChoice={(at) => {
          setChoice(at);
          setOffset(0);
          setData((old) => old && { ...old, pools: [] });
        }}
      />
      {!page && loading && <SongSkeleton rows={6} />}
      {!!page?.items.length && (
        <ul className="review-list" aria-busy={loading}>
          {page.items.map((song) => {
            const held = running(song.claim);
            const mine = !!held && held.user.id === me?.id;
            const taken = !!song.reserved || !!song.submission;
            const mark = song.high_quality
              ? "Remove the high quality mark"
              : "Mark as high quality";
            return (
              <SidebarSong
                key={song.key}
                song={song}
                onPlay={onPlay}
                onOpen={onOpen}
                actions={
                  <>
                    {pool === MARKED - 1 && me?.can_mark && (
                      <button
                        type="button"
                        className={`review-icon${song.high_quality ? " saved" : ""}`}
                        title={mark}
                        aria-label={`${mark}: ${song.title}`}
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await change(
                              song.high_quality ? "delete" : "put",
                              `high-quality/${song.key}`,
                            );
                          })
                        }
                      >
                        <Star
                          size={16}
                          fill={song.high_quality ? "currentColor" : "none"}
                        />
                      </button>
                    )}
                    {me &&
                      (mine
                        ? release(held)
                        : !held &&
                          !taken && (
                            <button
                              type="button"
                              className="review-icon"
                              disabled={busy || full}
                              title={
                                full
                                  ? "You can't claim any more songs yet"
                                  : "Claim for 24 hours"
                              }
                              aria-label={`Claim ${song.title}`}
                              onClick={() => void claim(song.key)}
                            >
                              <BookmarkPlus size={17} />
                            </button>
                          ))}
                  </>
                }
              >
                <small>
                  {[
                    song.requests > 0 && plural(song.requests, "request"),
                    plural(song.listeners, "listener"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                {(held || taken) && (
                  <span className="sidebar-song-tags">
                    {song.reserved && (
                      <em title={song.reserved.reason}>Reserved</em>
                    )}
                    {song.submission && (
                      <em>
                        {song.submission.status === "pending"
                          ? "In review"
                          : "Changes requested"}
                      </em>
                    )}
                    {held && (
                      <em
                        className={mine ? "mine" : undefined}
                        title={timeLeft(held.expires_at, now)}
                      >
                        {mine ? "Yours" : `@${held.user.username}`}
                        {" · "}
                        {timeLeft(held.expires_at, now)}
                      </em>
                    )}
                  </span>
                )}
              </SidebarSong>
            );
          })}
        </ul>
      )}
      {page && !page.items.length && !loading && !loadError && (
        <p className="review-empty">No songs here right now.</p>
      )}
      {page && (offset > 0 || page.total > PAGE) && (
        <div className="wanted-pages">
          <button
            type="button"
            className="review-icon"
            aria-label="Previous songs"
            disabled={!offset || loading}
            onClick={() => setOffset(Math.max(0, offset - PAGE))}
          >
            <ChevronLeft size={17} />
          </button>
          <span>
            {page.items.length
              ? `${offset + 1} to ${offset + page.items.length} of ${page.total.toLocaleString()}`
              : "Nothing on this page"}
          </span>
          <button
            type="button"
            className="review-icon"
            aria-label="Next songs"
            disabled={loading || offset + PAGE >= page.total}
            onClick={() => setOffset(offset + PAGE)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}
    </div>
  );
}
