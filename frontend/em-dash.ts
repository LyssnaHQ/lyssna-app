import { useEffect } from "react";
import { IS_MAC } from "./platform";

/** Alt+- types an em dash in the TTML Creator's text fields. */
export function useEmDash() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const minus = event.key === "-" || (IS_MAC && event.key === "–");
      if (
        !minus ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing
      )
        return;
      const field = event.target;
      if (
        !(
          field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLInputElement &&
            /^(text|search)$/.test(field.type))
        ) ||
        field.readOnly ||
        !field.closest(".ttml-creator")
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // The only way to type into a field that its own undo remembers.
      document.execCommand("insertText", false, "—");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
