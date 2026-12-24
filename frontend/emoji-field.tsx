import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { useAnchoredPopover } from "./anchored-popover";
import "./emoji-field.css";

type Names = Record<string, string>;
let names: Names | undefined;
let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= import("./emoji-names.json").then(
    (file) => {
      names = file.default;
    },
    () => {
      loading = undefined;
    },
  ));

const SHOWN = 5;
export interface EmojiMatch {
  start: number;
  end: number;
  names: string[];
  /** Typed out in full, closing colon included. */
  done: boolean;
}
/** The shortcode being typed just before the caret, like `:fire`. */
export function emojiMatch(
  text: string,
  caret: number,
  all: Names,
): EmojiMatch | undefined {
  const typed = /(?<![\p{L}\p{N}_]):([a-z0-9_+-]{1,80})(:?)$/iu.exec(
    text.slice(Math.max(0, caret - 84), caret),
  );
  if (!typed) return;
  const key = typed[1].toLowerCase();
  const at = { start: caret - typed[0].length, end: caret };
  const known = Object.hasOwn(all, key);
  if (typed[2]) return known ? { ...at, names: [key], done: true } : undefined;
  // A time such as 0:42 isn't one.
  if (key.length < 2 || /^\d+$/.test(key)) return;
  const found = known ? [key] : [];
  for (const name of Object.keys(all)) {
    if (found.length >= SHOWN) break;
    if (name !== key && name.startsWith(key)) found.push(name);
  }
  return found.length ? { ...at, names: found, done: false } : undefined;
}

/** A text box that turns `:fire:` into an emoji and suggests names. */
export function EmojiField({
  value,
  onText,
  fieldRef,
  onKeyDown,
  onBlur,
  maxLength,
  ...rest
}: Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange" | "onSelect"
> & {
  value: string;
  onText: (text: string) => void;
  fieldRef?: Ref<HTMLTextAreaElement>;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement | null>(null);
  const box = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLUListElement>(null);
  const [match, setMatch] = useState<EmojiMatch>();
  const [active, setActive] = useState(0);
  const caret = useRef<number | undefined>(undefined);
  useAnchoredPopover(!!match, box, panel);
  useLayoutEffect(() => {
    if (caret.current === undefined) return;
    field.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [value]);
  const insert = (text: string, { start, end }: EmojiMatch, name: string) => {
    setMatch(undefined);
    const glyph = names![name];
    const next = text.slice(0, start) + glyph + text.slice(end);
    if (maxLength !== undefined && next.length > maxLength) return onText(text);
    caret.current = start + glyph.length;
    onText(next);
  };
  const suggest = (input: HTMLTextAreaElement) => {
    const text = input.value;
    const found = names && emojiMatch(text, input.selectionEnd, names);
    if (found?.done) return insert(text, found, found.names[0]);
    setMatch(found);
    setActive(0);
    onText(text);
  };
  return (
    <>
      <textarea
        {...rest}
        ref={(element) => {
          field.current = element;
          box.current = element?.closest<HTMLElement>(".reply-box") ?? element;
          if (typeof fieldRef === "function") fieldRef(element);
          else if (fieldRef) fieldRef.current = element;
        }}
        value={value}
        maxLength={maxLength}
        aria-autocomplete="list"
        aria-controls={match ? id : undefined}
        aria-activedescendant={match ? `${id}-${active}` : undefined}
        onFocus={() => void load()}
        onBlur={(event) => {
          setMatch(undefined);
          onBlur?.(event);
        }}
        onChange={(event) => {
          if ((event.nativeEvent as InputEvent).isComposing) {
            setMatch(undefined);
            return onText(event.target.value);
          }
          suggest(event.currentTarget);
        }}
        onSelect={(event) => {
          if (match && event.currentTarget.selectionEnd !== match.end)
            setMatch(undefined);
        }}
        onKeyDown={(event) => {
          if (!match || event.nativeEvent.isComposing)
            return onKeyDown?.(event);
          const step =
            event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step)
            setActive(
              (active + step + match.names.length) % match.names.length,
            );
          else if (event.key === "Escape") setMatch(undefined);
          else if (event.key === "Enter" || event.key === "Tab")
            insert(value, match, match.names[active]);
          else return onKeyDown?.(event);
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {match && (
        <ul
          ref={panel}
          id={id}
          className="emoji-menu"
          role="listbox"
          aria-label="Emoji"
          popover="manual"
        >
          {match.names.map((name, index) => (
            <li
              key={name}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insert(value, match, name)}
            >
              <i aria-hidden="true">{names![name]}</i>
              <span>:{name}:</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
