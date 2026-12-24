import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import "./lyssna-sidebar.css";

/** A titled part of a sidebar tab that folds away and stays folded. */
export function SidebarGroup({
  title,
  count,
  urgent,
  note,
  folded = false,
  children,
}: {
  title: string;
  count?: number;
  /** Something here waits on this person. */
  urgent?: boolean;
  note?: string;
  folded?: boolean;
  children: ReactNode;
}) {
  const key = `lyssna:sidebar-group.${title}`;
  const [open, setOpen] = useState(() => {
    try {
      return (localStorage.getItem(key) ?? (folded ? "0" : "1")) === "1";
    } catch {
      return !folded;
    }
  });
  return (
    <section className="sidebar-group" aria-label={title}>
      <button
        type="button"
        className="sidebar-group-head"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          try {
            localStorage.setItem(key, open ? "0" : "1");
          } catch {
            // Folded for this visit only.
          }
        }}
      >
        <ChevronDown size={15} aria-hidden="true" />
        <span>{title}</span>
        {count !== undefined && (
          <small className={urgent && count ? "urgent" : undefined}>
            <span data-count={count}>{count}</span>
          </small>
        )}
      </button>
      {open && note && <p className="review-empty">{note}</p>}
      {open && children}
    </section>
  );
}
