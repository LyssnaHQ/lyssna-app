import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ClipboardCopy,
  Copy,
  MessageSquareQuote,
  TextQuote,
} from "lucide-react";
import { wordGroups } from "./lyric-motion";
import { reviewEditor, type ReviewQuote } from "./review-editor";
import {
  matchingReviewLines,
  matchingWordQuote,
  type ReviewQuoteWord,
} from "./review-quotes";
import type { Line, Lyrics } from "./types";

type Target = { x: number; y: number; line: ReviewQuote; word?: ReviewQuote };

const WORD = ".lyric-main .lyric-word-group";

function lineWords(
  line: Line,
  synced: boolean,
  groups = wordGroups(line.words),
): ReviewQuoteWord[] {
  if (groups.length)
    return groups.map((parts) => ({
      text: parts
        .map((part) => part.text)
        .join("")
        .trim(),
      startMs: synced ? parts[0].start_ms : undefined,
    }));
  return line.text
    .trim()
    .split(/\s+/u)
    .map((text) => ({ text, startMs: synced ? line.start_ms : undefined }));
}

function quoteTarget(
  event: MouseEvent<HTMLElement>,
  lyrics: Lyrics,
): Target | undefined {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest<HTMLElement>("[data-review-line]");
  if (!row) return;
  const lyric = lyrics.lines[Number(row.dataset.reviewLine)];
  if (!lyric?.text.trim()) return;
  const matches = matchingReviewLines(lyrics.lines, lyric, (line) => line.text);
  const line = {
    text: lyric.text,
    startsMs: lyrics.synced ? matches.map((match) => match.start_ms) : [],
  };
  const element =
    event.target.closest(WORD) ??
    Array.from(row.querySelectorAll(WORD)).find((word) =>
      Array.from(word.getClientRects()).some(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom,
      ),
    );
  const text = element?.textContent?.trim();
  const first = element?.querySelector<HTMLElement>(
    ".lyric-syllable[data-start]",
  );
  const start = Number(first?.dataset.start);
  const firstText = first?.textContent?.trim();
  let word: ReviewQuote | undefined;
  if (element && text) {
    // A word split into syllables quotes whole, from its first syllable.
    const groups = wordGroups(lyric.words);
    const index = groups.length
      ? groups.findIndex((parts) =>
          parts.some(
            (part) => part.start_ms === start && part.text.trim() === firstText,
          ),
        )
      : Array.from(row.querySelectorAll(WORD)).indexOf(element);
    word = matchingWordQuote(
      matches,
      lineWords(lyric, lyrics.synced, groups),
      index,
      (match) => lineWords(match, lyrics.synced),
    ) ?? {
      text,
      startsMs: lyrics.synced
        ? [Number.isFinite(start) && groups.length ? start : lyric.start_ms]
        : [],
    };
  }
  if (event.clientX || event.clientY)
    return { x: event.clientX, y: event.clientY, line, word };
  const { left, bottom } = (element ?? row).getBoundingClientRect();
  return { x: left, y: bottom, line, word };
}

/** While a review is open on this song, right-clicking a lyric line or word
 *  quotes it, with its time, into the reviewer's note. */
export function ReviewQuoteArea({
  uri,
  lyrics,
  onNotice,
  children,
}: {
  uri?: string;
  lyrics?: Lyrics | null;
  onNotice: (message: string, error?: boolean) => void;
  children: ReactNode;
}) {
  const context = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.quoteContext,
  );
  const [target, setTarget] = useState<Target>();
  const menu = useRef<HTMLDivElement>(null);
  const active = !!context && !!uri && context.uri === uri && !!lyrics;
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element || !target) return;
    element.style.left = `${Math.max(8, Math.min(target.x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector("button")?.focus({ preventScroll: true });
  }, [target]);
  const choose = (quote: ReviewQuote) => {
    setTarget(undefined);
    context?.comment(quote);
  };
  const copy = (quote: ReviewQuote, what: string) => {
    setTarget(undefined);
    void navigator.clipboard.writeText(quote.text.trim()).then(
      () => onNotice(`${what} copied.`),
      () => onNotice("Couldn't copy the lyrics.", true),
    );
  };
  return (
    <div
      style={{ display: "contents" }}
      onContextMenu={(event) => {
        if (!active) return;
        const next = quoteTarget(event, lyrics);
        if (!next) return;
        event.preventDefault();
        setTarget(next);
      }}
    >
      {children}
      {active &&
        target &&
        createPortal(
          <>
            <div
              className="popover-dismiss"
              onClick={() => setTarget(undefined)}
              onContextMenu={(event) => {
                event.preventDefault();
                setTarget(undefined);
              }}
            />
            <div
              ref={menu}
              className="song-menu popover review-quote-menu"
              role="menu"
              aria-label="Lyric actions"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                setTarget(undefined);
              }}
            >
              <button role="menuitem" onClick={() => choose(target.line)}>
                <TextQuote size={17} />
                Comment on line…
              </button>
              <button
                role="menuitem"
                disabled={!target.word}
                onClick={() => target.word && choose(target.word)}
              >
                <MessageSquareQuote size={17} />
                Comment on word…
              </button>
              <button role="menuitem" onClick={() => copy(target.line, "Line")}>
                <ClipboardCopy size={17} />
                Copy line
              </button>
              <button
                role="menuitem"
                disabled={!target.word}
                onClick={() => target.word && copy(target.word, "Word")}
              >
                <Copy size={17} />
                Copy word
              </button>
            </div>
          </>,
          document.querySelector(".application") ?? document.body,
        )}
    </div>
  );
}
