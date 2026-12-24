import type { KeyboardEvent } from "react";

const KEYS = ["ArrowDown", "ArrowUp", "Home", "End"];

/** Up, Down, Home and End move through a menu's buttons and its search. */
export function menuArrows(event: KeyboardEvent<HTMLElement>) {
  if (!KEYS.includes(event.key)) return;
  const typing = event.target instanceof HTMLInputElement;
  if (typing && (event.key === "Home" || event.key === "End")) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled)",
    ),
  );
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : event.key === "ArrowDown"
          ? index + 1
          : index < 0
            ? -1
            : index - 1;
  items.at(next % items.length)?.focus();
}
