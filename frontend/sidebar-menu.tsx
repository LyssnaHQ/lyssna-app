import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import "./lyssna-sidebar.css";

/** A box that opens a list as wide as itself, with a line about each choice. */
export function SidebarMenu<T extends string | number>({
  label,
  value,
  options,
  detail,
  disabled,
  onChange,
}: {
  /** What is being chosen, for screen readers. */
  label: string;
  value: T;
  options: { value: T; name: string; about?: string }[];
  /** Shown beside the choice. */
  detail?: string;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const chosen = options.find((option) => option.value === value);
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
  return (
    <div
      className="sidebar-menu"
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
        className="sidebar-menu-button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${chosen?.name ?? ""}`}
        onClick={() => setOpen(!open)}
      >
        <span>{chosen?.name}</span>
        {detail && <span className="sidebar-menu-detail">{detail}</span>}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="sort-menu sidebar-menu-list" role="menu">
          {options.map((option) => (
            <button
              type="button"
              key={option.value}
              role="menuitemradio"
              aria-checked={option.value === value}
              aria-label={option.name}
              onClick={() => {
                close();
                if (option.value !== value) onChange(option.value);
              }}
            >
              <span>
                <strong>{option.name}</strong>
                {option.about && <small>{option.about}</small>}
              </span>
              {option.value === value && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
