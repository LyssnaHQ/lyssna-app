import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { MessageSquareQuote, TextQuote } from "lucide-react";
import { wordGroups } from "./lyric-motion";
import { reviewEditor, type ReviewQuote } from "./review-editor";
import type { Lyrics } from "./types";

type Target = { x: number; y: number; line: ReviewQuote; word?: ReviewQuote };

const WORD = ".lyric-main .lyric-word-group";

function quoteTarget(
  event: MouseEvent<HTMLElement>,
  lyrics: Lyrics,
): Target | undefined {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest<HTMLElement>("[data-review-line]");
  if (!row) return;
  const lyric = lyrics.lines[Number(row.dataset.reviewLine)];
  if (!lyric?.text.trim()) return;
  const line = {
    text: lyric.text,
    startMs: lyrics.synced ? lyric.start_ms : undefined,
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
  // A word split into syllables quotes whole, from its first syllable.
  const group =
    Number.isFinite(start) &&
    wordGroups(lyric.words).find((parts) =>
      parts.some(
        (part) => part.start_ms === start && part.text.trim() === firstText,
      ),
    );
  const word = text
    ? {
        text: group
          ? group
              .map((part) => part.text)
              .join("")
              .trim()
          : text,
        startMs: group
          ? group[0].start_ms
          : Number.isFinite(start) && lyric.words.length
            ? start
            : line.startMs,
      }
    : undefined;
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
  children,
}: {
  uri?: string;
  lyrics?: Lyrics | null;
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
              aria-label="Review feedback"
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
            </div>
          </>,
          document.querySelector(".application") ?? document.body,
        )}
    </div>
  );
}
