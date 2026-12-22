import { useLayoutEffect, useRef } from "react";

/** Seats the clock above the title on a Canvas, or under a cover's title. */
export function useCountdownPlacement(docked: boolean, trackId: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const clock = ref.current;
    const page = clock?.closest<HTMLElement>(".lyrics-page");
    if (!clock || !page || !docked) return;

    function place() {
      if (!clock || !page) return;
      const album = page.querySelector<HTMLElement>(".lyrics-album");
      const rows = Array.from(
        page.querySelectorAll<HTMLElement>(
          ".lyrics-album :is(.lyrics-title, .lyrics-artists)",
        ),
      ).filter((row) => row.offsetWidth);
      delete clock.dataset.dock;
      delete clock.dataset.centred;
      if (!album?.offsetWidth || page.matches(".narrow, .no-artwork")) return;
      const canvas = album.querySelector<HTMLElement>(
        ":scope > .lyrics-canvas-cover",
      );
      let size: number;
      if (page.classList.contains("canvas-lyrics") && canvas) {
        if (!rows.length) return;
        const row = rows[0];
        const right = page.classList.contains("artwork-right");
        const inset = parseFloat(
          getComputedStyle(rows[rows.length - 1]).paddingLeft,
        );
        const edge = right
          ? page.clientWidth - row.offsetLeft - row.offsetWidth
          : row.offsetLeft;
        const top = Math.min(...rows.map((node) => node.offsetTop));
        size = Math.min(page.clientWidth * 0.06, page.clientHeight * 0.09, 92);
        // An instrumental centres its picture and title.
        const centred = page.classList.contains("instrumental");
        if (centred) clock.dataset.centred = "";
        clock.style.setProperty(
          "--clock-edge",
          (centred ? row.offsetLeft + row.offsetWidth / 2 : edge + inset) +
            "px",
        );
        clock.style.setProperty(
          "--clock-bottom",
          page.clientHeight - top + size * 0.42 + "px",
        );
        clock.dataset.dock = "canvas";
      } else {
        const bottom = album.offsetTop + album.offsetHeight;
        const room = page.clientHeight - bottom;
        // The clock stands about two and a half digits tall, plus a gap on each side.
        size = Math.min(album.offsetWidth / 6, room / 3.4, 76);
        if (size < 26) return;
        clock.style.setProperty("--clock-edge", album.offsetLeft + "px");
        clock.style.setProperty("--clock-width", album.offsetWidth + "px");
        clock.style.setProperty(
          "--clock-top",
          bottom + Math.min(size * 0.7, (room - size * 2.5) / 2) + "px",
        );
        clock.dataset.dock = "cover";
      }
      clock.style.setProperty("--clock-size", size + "px");
    }

    const resize = new ResizeObserver(place);
    function observe() {
      if (!page) return;
      resize.disconnect();
      resize.observe(page);
      page
        .querySelectorAll(
          ".lyrics-album, .lyrics-canvas-cover, .lyrics-title, .lyrics-artists",
        )
        .forEach((node) => resize.observe(node));
      place();
    }
    const changes = new MutationObserver(observe);
    changes.observe(page, { attributes: true, attributeFilter: ["class"] });
    const album = page.querySelector(".lyrics-album");
    if (album) changes.observe(album, { childList: true, subtree: true });
    observe();
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, [docked, trackId]);
  return ref;
}
