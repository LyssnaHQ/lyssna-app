import { useEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
import { geniusTitle, otherVersion } from "./genius-title";
import {
  forgetLocalLink,
  geniusPageUrl,
  localLink,
  parseGeniusLink,
  saveLocalLink,
  type GeniusLink,
} from "./genius";
import type { Track } from "./types";

interface StoredPage {
  genius_id: number | null;
  url: string | null;
  title: string | null;
  artist: string | null;
  source: "user" | "reviewer" | "search";
}
interface GeniusMatch {
  /** Missing when Lyssna can't tell which recording this is. */
  isrc: string | null;
  page: StoredPage | null;
  /** Acting as another account, which must not change shared links. */
  acting: boolean;
}

const lookup = (track: Track) => rpc<GeniusMatch>("genius_match", { track });
const linkText = (link?: GeniusLink) =>
  link ? ("url" in link ? link.url : String(link.id)) : "";

const SOURCES = {
  search: "Found automatically",
  user: "Chosen by a member",
  reviewer: "Chosen by a reviewer",
};
const skipped = (title: string, page?: StoredPage | null) =>
  page?.source === "search" && otherVersion(title, page);
const describe = (title: string, page: StoredPage) =>
  `${skipped(title, page) ? "Skipped automatic match" : SOURCES[page.source]}: ${
    page.genius_id === null
      ? "no Genius page"
      : [page.artist, page.title].filter(Boolean).join(" - ")
  }`;

/** Opens the song's page, or a Genius search when none is known. */
export async function openGenius(track: Track) {
  const found = await lookup(track).catch(() => null);
  const title = geniusTitle(track.name, track.artists.map(artist => artist.name));
  const page = found?.page;
  if (page && page.genius_id === null)
    throw new Error("This song is marked as having no Genius page.");
  const link: GeniusLink | undefined = skipped(title, page) ? undefined : page
    ? page.url
      ? { url: page.url }
      : { id: page.genius_id! }
    : localLink(track.uri);
  await rpc("open_review_link", {
    url: link
      ? geniusPageUrl(link)
      : `https://genius.com/search?q=${encodeURIComponent(
          `${title} ${track.artists[0]?.name ?? ""}`.trim(),
        )}`,
  });
}

/** Picks the Genius page a song uses: for everyone by its ISRC, or on this
 *  device for a song without one. */
export function GeniusLinkForm({
  track,
  reviewer,
  notify,
  onDone,
}: {
  track: Track;
  reviewer: boolean;
  notify: (message: string, error?: boolean) => void;
  onDone: () => void;
}) {
  const [match, setMatch] = useState<GeniusMatch>();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    lookup(track).then(
      (found) => {
        if (!live.current) return;
        setMatch(found);
        setValue(
          found.page
            ? (found.page.url ?? String(found.page.genius_id ?? ""))
            : found.isrc
              ? ""
              : linkText(localLink(track.uri)),
        );
      },
      (error) => {
        if (!live.current) return;
        notify(String(error), true);
        onDone();
      },
    );
    return () => {
      live.current = false;
    };
  }, [track.uri]);

  const isrc = match?.isrc;
  const title = geniusTitle(track.name, track.artists.map(artist => artist.name));
  const description = match?.page ? describe(title, match.page) : "";
  const locked =
    !!match &&
    (match.acting || (match.page?.source === "reviewer" && !reviewer));
  const saved = isrc ? !!match?.page : !!localLink(track.uri);
  const change = async (link: GeniusLink | "none" | undefined) => {
    if (!match || busy || locked) return;
    setBusy(true);
    try {
      if (isrc)
        await rpc("set_genius_match", {
          isrc,
          link: link === "none" ? undefined : link,
          none: link === "none",
        });
      else if (link && link !== "none") saveLocalLink(track.uri, link);
      else forgetLocalLink(track.uri);
      notify(
        !link
          ? "Genius link cleared. The next lookup searches again."
          : link === "none"
            ? "Marked as having no Genius page."
            : isrc
              ? "Genius link saved for everyone."
              : "Genius link saved on this device.",
      );
      if (live.current) onDone();
    } catch (error) {
      notify(String(error), true);
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const save = () => {
    const link = parseGeniusLink(value);
    if (link) void change(link);
    else notify("Paste a Genius lyrics link or song ID.", true);
  };
  return (
    <div
      className="ttml-meta-menu ttml-genius-link"
      role="group"
      aria-label="Link Genius song"
    >
      <label>
        Genius link or song ID
        <input
          autoFocus
          disabled={!match || busy || locked}
          value={value}
          placeholder="https://genius.com/..."
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            save();
          }}
        />
      </label>
      <small role="status">
        {!match
          ? "Looking up the link…"
          : locked
            ? `${description ? `${description}. ` : ""}${match.acting ? "Stop acting as another account to change it." : "Only reviewers can change it."}`
            : isrc
              ? `${description || "No link yet"}. Changes apply to everyone.`
              : "This song has no ISRC, so the link stays on this device."}
      </small>
      {match && !locked && (
        <>
          <button disabled={busy || !value.trim()} onClick={save}>
            Save link
          </button>
          {isrc && match.page?.genius_id !== null && (
            <button disabled={busy} onClick={() => void change("none")}>
              No Genius page for this song
            </button>
          )}
          {saved && (
            <button disabled={busy} onClick={() => void change(undefined)}>
              Clear link
            </button>
          )}
        </>
      )}
      <button onClick={onDone}>Back</button>
    </div>
  );
}
