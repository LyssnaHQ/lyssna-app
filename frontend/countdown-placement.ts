import { useLayoutEffect, useRef } from "react";
import { SLIDE_END } from "./layout-transition";

/** Seats the clock above the title on a Canvas, or under a cover's title. */
export function useCountdownPlacement(docked: boolean, trackId: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const clock = ref.current;
    const page = clock?.closest<HTMLElement>(".lyrics-page");
    if (!clock || !page || !docked) return;

    let frame = 0;

    function place() {
      frame = 0;
      if (!clock || !page || page.closest(".workspace[data-sliding]")) return;
      const album = page.querySelector<HTMLElement>(".lyrics-album");
      const rows = Array.from(
        page.querySelectorAll<HTMLElement>(
          ".lyrics-album :is(.lyrics-title, .lyrics-artists)",
        ),
      ).filter((row) => row.offsetWidth);
      const albumWidth = album?.offsetWidth ?? 0;
      if (!album || !albumWidth || page.matches(".narrow, .no-artwork")) {
        delete clock.dataset.dock;
        delete clock.dataset.centred;
        return;
      }
      const canvas = album.querySelector<HTMLElement>(
        ":scope > .lyrics-canvas-cover",
      );
      if (page.classList.contains("canvas-lyrics") && canvas) {
        if (!rows.length) {
          delete clock.dataset.dock;
          delete clock.dataset.centred;
          return;
        }
        const row = rows[0];
        const right = page.classList.contains("artwork-right");
        const inset = parseFloat(
          getComputedStyle(rows[rows.length - 1]).paddingLeft,
        );
        const pageW = page.clientWidth;
        const pageH = page.clientHeight;
        const edge = right ? pageW - row.offsetLeft - row.offsetWidth : row.offsetLeft;
        const top = Math.min(...rows.map((node) => node.offsetTop));
        const size = Math.min(pageW * 0.06, pageH * 0.09, 92);
        const centred = page.classList.contains("instrumental");
        const edgeValue = centred
          ? row.offsetLeft + row.offsetWidth / 2
          : edge + inset;
        const bottomValue = pageH - top + size * 0.42;

        if (centred) clock.dataset.centred = "";
        else delete clock.dataset.centred;
        clock.style.setProperty("--clock-edge", edgeValue + "px");
        clock.style.setProperty("--clock-bottom", bottomValue + "px");
        clock.style.setProperty("--clock-size", size + "px");
        clock.dataset.dock = "canvas";
      } else {
        const bottom = album.offsetTop + album.offsetHeight;
        const room = page.clientHeight - bottom;
        const size = Math.min(albumWidth / 6, room / 3.4, 76);
        if (size < 26) {
          delete clock.dataset.dock;
          delete clock.dataset.centred;
          return;
        }
        const albumLeft = album.offsetLeft;
        delete clock.dataset.centred;
        clock.style.setProperty("--clock-edge", albumLeft + "px");
        clock.style.setProperty("--clock-width", albumWidth + "px");
        clock.style.setProperty(
          "--clock-top",
          bottom + Math.min(size * 0.7, (room - size * 2.5) / 2) + "px",
        );
        clock.style.setProperty("--clock-size", size + "px");
        clock.dataset.dock = "cover";
      }
    }

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const resize = new ResizeObserver(schedule);
    function observe() {
      if (!page) return;
      resize.disconnect();
      resize.observe(page);
      page
        .querySelectorAll(
          ".lyrics-album, .lyrics-canvas-cover, .lyrics-title, .lyrics-artists",
        )
        .forEach((node) => resize.observe(node));
      schedule();
    }
    const changes = new MutationObserver(observe);
    changes.observe(page, { attributes: true, attributeFilter: ["class"] });
    const album = page.querySelector(".lyrics-album");
    if (album) changes.observe(album, { childList: true, subtree: true });
    window.addEventListener(SLIDE_END, schedule);
    observe();
    place();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      changes.disconnect();
      window.removeEventListener(SLIDE_END, schedule);
    };
  }, [docked, trackId]);
  return ref;
}
