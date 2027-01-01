import { useLayoutEffect, type RefObject } from "react";

// Only repeated syllables offer internal break points. Keep stretched
// spellings and compounds in one box unless wider than the column.
export function repeatingRun(words: readonly { text: string }[]) {
  if (!words.some(word => /[-‐]/u.test(word.text))) return false;
  const parts = words.map(word => word.text).join("").trim().toLowerCase()
    .replace(/^\P{L}+|\P{L}+$/gu, "").split(/[-‐]/u);
  return parts.length > 1 && parts[0].length > 0 && parts.every(part => part === parts[0]);
}

// Borrow only the trailing gutter, and only if the final visual row disappears.
// Observe rows rather than playback time. Batch reads and writes across the song.
export function useShortEndings(scroll: RefObject<HTMLElement | null>, lyrics: object,
  settings: { lyrics_wide_duet?: boolean; lyrics_right_align?: boolean; lyrics_flip_duet?: boolean;
    lyrics_font_enabled?: boolean; lyric_font?: string; lyric_size?: number; lyrics_highlighter?: boolean }, enabled: boolean) {
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box || !enabled) return;
    const view = box.ownerDocument.defaultView!;
    const rows = Array.from(box.querySelectorAll<HTMLElement>(":scope > .lyric-line"));
    const duet = !!box.closest(".lyrics-wide-duet.has-duet");
    const limit = box.closest(".has-duet") ? 3 : 2;
    const sizes = new WeakMap<HTMLElement, string>();
    const reset = (main: HTMLElement) => {
      main.style.removeProperty("margin-left");
      main.style.removeProperty("margin-right");
    };
    function fit(changed: HTMLElement[]) {
      const mains = changed.flatMap(row => {
        const main = row.querySelector<HTMLElement>(":scope > .lyric-main");
        return main ? [main] : [];
      });
      mains.forEach(reset);
      const gutter = Math.max(0, parseFloat(view.getComputedStyle(box!).paddingLeft) - 16);
      const candidates = mains.flatMap(main => {
        const style = view.getComputedStyle(main);
        const height = main.offsetHeight;
        if (height < parseFloat(style.lineHeight) * 1.5) return [];
        const words = main.querySelectorAll<HTMLElement>(".lyric-word, .review-plain-word, .highlighter-word");
        const last = words[words.length - 1];
        if (!last) return [];
        const top = last.offsetTop;
        let at = words.length - 1;
        while (at >= 0 && top - words[at].offsetTop < parseFloat(style.fontSize) * 0.5) {
          if (words.length - at > limit || (words[at].textContent?.trim().length ?? 0) > 7) return [];
          at--;
        }
        if (at < 0) return [];
        const right = style.textAlign === "right" || (style.textAlign === "start" && style.direction === "rtl");
        const row = view.getComputedStyle(main.parentElement!);
        const reserve = parseFloat(right ? row.paddingLeft : row.paddingRight);
        const extra = duet && reserve ? reserve * 0.7 : gutter;
        return extra > 0 ? [{ main, height, right, extra }] : [];
      });
      for (const { main, right, extra } of candidates)
        main.style[right ? "marginLeft" : "marginRight"] = "-" + extra + "px";
      const failed = candidates.filter(({ main, height }) => main.offsetHeight >= height);
      for (const { main } of failed) reset(main);
      for (const row of changed) sizes.set(row, row.clientWidth + "/" + row.clientHeight);
    }
    const refresh = () => fit(rows);
    refresh();
    const observer = new view.ResizeObserver(entries => {
      const changed = entries.map(entry => entry.target as HTMLElement)
        .filter(row => sizes.get(row) !== row.clientWidth + "/" + row.clientHeight);
      if (changed.length) fit(changed);
    });
    rows.forEach(row => observer.observe(row));
    box.ownerDocument.fonts?.addEventListener("loadingdone", refresh);
    return () => {
      observer.disconnect();
      box.ownerDocument.fonts?.removeEventListener("loadingdone", refresh);
      rows.forEach(row => {
        const main = row.querySelector<HTMLElement>(".lyric-main");
        if (main) reset(main);
      });
    };
  }, [scroll, lyrics, enabled, settings.lyrics_wide_duet, settings.lyrics_right_align,
    settings.lyrics_flip_duet, settings.lyrics_font_enabled, settings.lyric_font, settings.lyric_size, settings.lyrics_highlighter]);
}
