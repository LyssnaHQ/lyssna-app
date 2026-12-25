import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { Check, ChevronDown } from "lucide-react";
import { useAnchoredPopover } from "./anchored-popover";

type SuggestionInputProps = Pick<
  ComponentPropsWithoutRef<"input">,
  "id" | "required" | "autoFocus" | "placeholder" | "name" | "onPaste" | "dir"
> & {
  label: string;
  value: string;
  options: readonly string[];
  optionKey?: (value: string) => string;
  onChange(value: string): void;
  onChoose?(value: string): void;
  /** Takes the typed text on Enter or a comma instead of finishing. */
  onCommitText?(value: string): void;
  /** Lists every option on focus and keeps the list open after a choice;
   *  "replace" closes it, as the choice takes the field's place. */
  openOnFocus?: boolean | "replace";
};

const lowercase = (value: string) => value.toLowerCase();

/** A text field with a filtered list of suggestions under it. */
export function SuggestionInput({
  label,
  value,
  options,
  optionKey = lowercase,
  onChange,
  onChoose = onChange,
  onCommitText,
  openOnFocus,
  ...inputProps
}: SuggestionInputProps) {
  const id = useId();
  const control = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string>();
  const [active, setActive] = useState(-1);
  const adding = openOnFocus === true;
  const filter = optionKey((adding ? value : query)?.trim() ?? "");
  const matches = options.filter((option) =>
    optionKey(option).includes(filter),
  );
  const expanded = open && matches.length > 0;
  const highlighted = expanded ? matches[active] : undefined;
  useAnchoredPopover(expanded, control, list);
  useLayoutEffect(() => {
    if (highlighted !== undefined)
      list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [highlighted, active]);

  const close = () => {
    setOpen(false);
    setQuery(undefined);
    setActive(-1);
  };
  const commit = (option: string, accept = onChoose) => {
    setOpen(adding);
    setQuery(undefined);
    setActive(-1);
    accept(option);
  };

  return (
    <div className="ttml-suggestion" ref={control}>
      <input
        {...inputProps}
        ref={input}
        type="text"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={
          highlighted === undefined ? undefined : `${id}-${active}`
        }
        value={value}
        autoComplete="off"
        spellCheck={false}
        onFocus={(event) => {
          event.currentTarget.select();
          if (openOnFocus) setOpen(true);
        }}
        onClick={() => {
          if (openOnFocus) setOpen(true);
        }}
        onBlur={close}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setQuery(next);
          setActive(-1);
          setOpen(true);
          onChange(next);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (
            onCommitText &&
            (event.key === "," ||
              (event.key === "Enter" &&
                highlighted === undefined &&
                value.trim()))
          ) {
            event.preventDefault();
            commit(value, onCommitText);
          } else if (event.key === "Escape" && expanded) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "Enter" && highlighted !== undefined) {
            event.preventDefault();
            commit(highlighted);
          } else if (
            matches.length &&
            (event.key === "ArrowDown" || event.key === "ArrowUp")
          ) {
            event.preventDefault();
            setOpen(true);
            setActive(
              event.key === "ArrowDown"
                ? (active + 1) % matches.length
                : active <= 0
                  ? matches.length - 1
                  : active - 1,
            );
          }
        }}
      />
      {!adding && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${expanded ? "Hide" : "Show"} ${label.toLowerCase()} suggestions`}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            input.current?.focus();
            setOpen(!open);
            setActive(-1);
          }}
        >
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
      <ul
        className="ttml-suggestion-options"
        ref={list}
        id={id}
        popover="manual"
        role="listbox"
        aria-label={`${label} suggestions`}
      >
        {matches.map((option, index) => (
          <li
            key={option}
            id={`${id}-${index}`}
            role="option"
            aria-selected={option === value}
            data-active={index === active || undefined}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => commit(option)}
          >
            <span>{option}</span>
            {option === value && <Check size={14} aria-hidden="true" />}
          </li>
        ))}
      </ul>
    </div>
  );
}
