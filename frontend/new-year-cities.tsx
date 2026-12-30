import { useLayoutEffect, useRef, useState } from "react";
import type { Place } from "./world-midnights";

const MOST = 5;
const GAP = 0.7;
const FLAG = 1.8;

/** Keeps the cities' order, with those of one country sharing its flag. */
export function byCountry(places: Place[]) {
  const groups: { Flag?: Place["Flag"]; names: string[] }[] = [];
  for (const { name, Flag } of places) {
    const group = Flag && groups.find((item) => item.Flag === Flag);
    if (group) group.names.push(name);
    else groups.push({ Flag, names: [name] });
  }
  return groups;
}

/** The most cities that stay at least `least` tall in `width`, and the size
 *  that fills it with them. `measure` gives a text's width in ems, which
 *  shifts a little with its size in fonts with optical sizing. */
export function fitCities(
  places: Place[],
  width: number,
  least: number,
  most: number,
  measure: (text: string, size: number) => number,
) {
  for (let count = Math.min(MOST, places.length); ; count--) {
    const groups = byCountry(places.slice(0, count));
    let size = least;
    for (let pass = 0; pass < 3; pass++)
      size =
        width /
        groups.reduce(
          (sum, { Flag, names }) =>
            sum + (Flag ? FLAG : 0) + measure(names.join(", "), size),
          GAP * (groups.length - 1),
        );
    if (size >= least || count <= 1)
      return { count, size: Math.min(size, most) };
  }
}

let ruler: CanvasRenderingContext2D | null | undefined;

/** The next cities to reach midnight. Along the top of a Canvas they always
 *  fill their row; elsewhere they only shrink to fit. */
export function Cities({ places }: { places: Place[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState({ count: 2, size: 0 });
  useLayoutEffect(() => {
    const row = ref.current;
    const clock = row?.closest<HTMLElement>(".new-year-countdown");
    if (!row || !clock || !places.length) return;
    function update() {
      if (!row || !clock || !clock.clientWidth) return;
      const style = getComputedStyle(clock);
      ruler ??= document.createElement("canvas").getContext("2d");
      if (!ruler) return;
      const { fontWeight, fontFamily } = style;
      const measure = (text: string, size: number) => {
        ruler!.font = `${fontWeight} ${size}px ${fontFamily}`;
        return ruler!.measureText(text).width / size;
      };
      const text = parseFloat(style.fontSize);
      const digits = parseFloat(style.getPropertyValue("--clock-size")) || 34;
      const canvas = clock.dataset.dock === "canvas";
      const centred = canvas && !!clock.closest(".instrumental");
      let next;
      if (canvas && !centred) {
        const compact = "compact" in clock.dataset;
        next = fitCities(
          places,
          // Canvas measures text up to 0.7% narrower than the page draws it.
          row.clientWidth * 0.992,
          compact ? 11.5 : digits * 0.2,
          compact ? 26 : digits * 0.48,
          measure,
        );
      } else {
        const beside = (
          centred
            ? [row.nextElementSibling, clock.querySelector(".new-year-label")]
            : []
        ).reduce(
          (sum, node) =>
            sum + (node instanceof HTMLElement ? node.offsetWidth + text : 0),
          0,
        );
        const width = clock.clientWidth * (centred ? 1 : 0.9) - beside;
        next = fitCities(places, width, text * 0.9, text, measure);
      }
      setFit((last) =>
        last.count === next.count && Math.abs(last.size - next.size) < 0.05
          ? last
          : next,
      );
    }
    const resize = new ResizeObserver(update);
    resize.observe(clock);
    resize.observe(row);
    const docked = new MutationObserver(update);
    docked.observe(clock, {
      attributes: true,
      attributeFilter: ["data-dock", "data-compact", "style"],
    });
    document.fonts.addEventListener("loadingdone", update);
    update();
    return () => {
      resize.disconnect();
      docked.disconnect();
      document.fonts.removeEventListener("loadingdone", update);
    };
  }, [places]);
  return (
    <span
      ref={ref}
      className="new-year-cities"
      style={fit.size ? { fontSize: fit.size } : undefined}
    >
      {byCountry(places.slice(0, fit.count)).map(({ Flag, names }) => (
        <span key={names[0]} className="new-year-place">
          {Flag && <Flag aria-hidden="true" />}
          <span>{names.join(", ")}</span>
        </span>
      ))}
    </span>
  );
}
