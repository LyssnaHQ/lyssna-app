const REVEAL_DISTANCE = 280;
const MIN_THUMB_HEIGHT = 24;
const MAX_THUMB_HEIGHT = 180;
const MAX_THUMB_RATIO = 0.4;
const EDGE_FADE_HEIGHT = 12;

const SCROLLERS =
  ".library-list, .browse-scroll, .now-playing-scroll, .artist-about-dialog, .review-panel, .lyrics-settings-scroll, .animator-panel-body";

export interface OverlayScrollbarOptions {
  browse?: () => void;
  symmetricEdge?: boolean;
  alignTo?: string;
  observeContent?: boolean;
  observeSubtree?: boolean;
  fadeEdges?: boolean;
  alignRight?: boolean;
}

export function bindOverlayScrollbar(
  node: HTMLElement,
  rail: HTMLInputElement,
  options: OverlayScrollbarOptions = {},
): () => void {
  const area = rail.parentElement;
  const view = rail.ownerDocument.defaultView;
  if (!area || !view) return () => {};

  const {
    symmetricEdge = false,
    alignTo,
    observeContent = false,
    observeSubtree = false,
    fadeEdges = false,
    alignRight = false,
  } = options;

  let hoverFrame = 0;
  let clientX = 0;
  let clientY = 0;
  let cachedRailRect: { right: number; top: number; bottom: number } | null =
    null;
  const onPointerMove = (event: PointerEvent) => {
    if (
      event.pointerType === "touch" ||
      rail.hidden ||
      rail.hasAttribute("data-dragging")
    )
      return;
    clientX = event.clientX;
    clientY = event.clientY;
    if (hoverFrame) return;
    hoverFrame = view.requestAnimationFrame(() => {
      hoverFrame = 0;
      const bounds = (cachedRailRect ??= rail.getBoundingClientRect());
      const distance = bounds.right - clientX;
      rail.toggleAttribute(
        "data-near-edge",
        distance >= 0 &&
          distance <= REVEAL_DISTANCE &&
          clientY >= bounds.top &&
          clientY <= bounds.bottom,
      );
    });
  };
  const onPointerLeave = () => {
    view.cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    rail.removeAttribute("data-near-edge");
  };
  area.addEventListener("pointerenter", onPointerMove);
  area.addEventListener("pointermove", onPointerMove, { passive: true });
  area.addEventListener("pointerleave", onPointerLeave);

  let extent = 0;
  let thumbHeight = 0;
  let measureFrame = 0;
  let lastFadeStart = -1;
  let lastFadeEnd = -1;
  let drag:
    | { pointerId: number; top: number; travel: number; grabOffset: number }
    | undefined;

  const position = () => {
    const top = node.scrollTop;
    if (extent > 0 && !drag)
      rail.valueAsNumber = Math.max(0, Math.min(100, (top / extent) * 100));
    if (fadeEdges && extent > 1) {
      const fs = Math.max(0, Math.min(EDGE_FADE_HEIGHT, top));
      const fe = Math.max(0, Math.min(EDGE_FADE_HEIGHT, extent - top));
      if (fs !== lastFadeStart) {
        lastFadeStart = fs;
        node.style.setProperty("--scroll-fade-start", `${fs}px`);
      }
      if (fe !== lastFadeEnd) {
        lastFadeEnd = fe;
        node.style.setProperty("--scroll-fade-end", `${fe}px`);
      }
    }
  };

  const measure = () => {
    measureFrame = 0;
    cachedRailRect = null;
    extent = node.scrollHeight - node.clientHeight;
    if (fadeEdges) node.toggleAttribute("data-scroll-fade", extent > 1);
    if (extent <= 1 || !node.isConnected) {
      rail.hidden = true;
      return;
    }

    const anchor = area.getBoundingClientRect();
    const viewport = node.getBoundingClientRect();
    const scale = anchor.height / area.offsetHeight || 1;
    const top =
      (viewport.top - anchor.top) / scale + node.clientTop - area.clientTop;
    const viewportStart = Math.max(0, top);
    const viewportEnd = Math.min(area.clientHeight, top + node.clientHeight);
    const inset = Math.max(viewportStart, area.clientHeight - viewportEnd);
    const symmetric = symmetricEdge && inset * 2 < area.clientHeight;
    let start = symmetric ? inset : viewportStart;
    let end = symmetric ? area.clientHeight - inset : viewportEnd;
    if (alignTo) {
      const first = Array.from(
        node.querySelectorAll<HTMLElement>(alignTo),
      ).find((box) => box.offsetHeight > 0);
      if (first) {
        const gap = Math.max(
          0,
          (first.getBoundingClientRect().top - viewport.top) / scale +
            node.scrollTop -
            node.clientTop,
        );
        if (gap * 2 + MIN_THUMB_HEIGHT < end - start) {
          start += gap;
          end -= gap;
        }
      }
    }
    const height = Math.max(0, end - start);
    if (height <= 0) {
      rail.hidden = true;
      return;
    }
    let rightOffset = 0;
    if (alignRight) {
      const scaleX = anchor.width / area.offsetWidth || 1;
      const areaRightBorder =
        area.offsetWidth - area.clientLeft - area.clientWidth;
      const nodeRightBorder =
        node.offsetWidth - node.clientLeft - node.clientWidth;
      rightOffset = Math.max(
        0,
        (anchor.right - viewport.right) / scaleX -
          areaRightBorder +
          nodeRightBorder,
      );
      rail.style.setProperty("--overlay-scroll-right", `${rightOffset}px`);
      cachedRailRect = {
        right: anchor.right - rightOffset * scaleX,
        top: anchor.top + start * scale,
        bottom: anchor.top + end * scale,
      };
    } else {
      cachedRailRect = {
        right: anchor.right,
        top: anchor.top + start * scale,
        bottom: anchor.top + end * scale,
      };
    }
    rail.style.setProperty("--overlay-scroll-top", `${start}px`);
    rail.style.setProperty("--overlay-scroll-height", `${height}px`);
    rail.hidden = false;
    const maxThumb = Math.max(
      MIN_THUMB_HEIGHT,
      Math.min(height * MAX_THUMB_RATIO, MAX_THUMB_HEIGHT),
    );
    thumbHeight = Math.min(
      height,
      Math.min(
        maxThumb,
        Math.max(
          MIN_THUMB_HEIGHT,
          (height * node.clientHeight) / node.scrollHeight,
        ),
      ),
    );
    rail.style.setProperty("--overlay-scroll-thumb-height", `${thumbHeight}px`);
    position();
  };

  const scheduleMeasure = () => {
    if (!measureFrame) measureFrame = view.requestAnimationFrame(measure);
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    options.browse?.();
    const scale =
      event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
          ? node.clientHeight
          : 1;
    node.scrollTop += event.deltaY * scale;
  };

  const onInput = () => {
    options.browse?.();
    const max = node.scrollHeight - node.clientHeight;
    if (max > 0) node.scrollTop = (rail.valueAsNumber / 100) * max;
  };

  const dragTo = (event: PointerEvent) => {
    if (drag?.pointerId !== event.pointerId) return;
    const ratio = Math.max(
      0,
      Math.min(1, (event.clientY - drag.top - drag.grabOffset) / drag.travel),
    );
    options.browse?.();
    rail.valueAsNumber = ratio * 100;
    node.scrollTo({ top: ratio * extent, behavior: "instant" });
  };

  const startDrag = (event: PointerEvent) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      drag ||
      rail.hidden ||
      extent <= 0
    )
      return;
    const bounds = rail.getBoundingClientRect();
    const visibleThumb = (thumbHeight * bounds.height) / rail.clientHeight;
    const travel = bounds.height - visibleThumb;
    if (!(travel > 0)) return;
    const thumbTop = (node.scrollTop / extent) * travel;
    const withinThumb = event.clientY - bounds.top - thumbTop;
    const grabOffset =
      withinThumb >= 0 && withinThumb <= visibleThumb
        ? withinThumb
        : visibleThumb / 2;
    event.preventDefault();
    rail.focus({ preventScroll: true });
    rail.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, top: bounds.top, travel, grabOffset };
    rail.setAttribute("data-dragging", "");
    dragTo(event);
  };

  const endDrag = (event?: PointerEvent) => {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const { pointerId } = drag;
    drag = undefined;
    if (rail.hasPointerCapture(pointerId))
      rail.releasePointerCapture(pointerId);
    rail.removeAttribute("data-dragging");
    position();
  };

  const resize = new ResizeObserver(scheduleMeasure);
  const observe = () => {
    resize.disconnect();
    resize.observe(node);
    resize.observe(area);
    if (observeContent)
      for (const child of node.children) resize.observe(child);
  };
  const mutations =
    observeContent || observeSubtree
      ? new MutationObserver(() => {
          if (observeContent) observe();
          scheduleMeasure();
        })
      : undefined;
  mutations?.observe(node, { childList: true, subtree: observeSubtree });
  observe();

  node.addEventListener("scroll", position, { passive: true });
  rail.addEventListener("pointerenter", measure);
  rail.addEventListener("wheel", onWheel, { passive: false });
  rail.addEventListener("input", onInput);
  rail.addEventListener("pointerdown", startDrag);
  rail.addEventListener("pointermove", dragTo);
  rail.addEventListener("pointerup", endDrag);
  rail.addEventListener("pointercancel", endDrag);
  rail.addEventListener("lostpointercapture", endDrag);
  node.ownerDocument.fonts?.addEventListener("loadingdone", scheduleMeasure);
  measure();

  return () => {
    area.removeEventListener("pointerenter", onPointerMove);
    area.removeEventListener("pointermove", onPointerMove);
    area.removeEventListener("pointerleave", onPointerLeave);
    onPointerLeave();
    view.cancelAnimationFrame(measureFrame);
    measureFrame = 0;
    resize.disconnect();
    mutations?.disconnect();
    node.removeEventListener("scroll", position);
    rail.removeEventListener("pointerenter", measure);
    rail.removeEventListener("wheel", onWheel);
    rail.removeEventListener("input", onInput);
    rail.removeEventListener("pointerdown", startDrag);
    rail.removeEventListener("pointermove", dragTo);
    rail.removeEventListener("pointerup", endDrag);
    rail.removeEventListener("pointercancel", endDrag);
    rail.removeEventListener("lostpointercapture", endDrag);
    endDrag();
    node.ownerDocument.fonts?.removeEventListener(
      "loadingdone",
      scheduleMeasure,
    );
    if (fadeEdges) {
      node.removeAttribute("data-scroll-fade");
      node.style.removeProperty("--scroll-fade-start");
      node.style.removeProperty("--scroll-fade-end");
    }
  };
}

function attach(scroller: HTMLElement) {
  const host = scroller.parentElement;
  if (!host) return () => {};
  if (getComputedStyle(host).position === "static")
    host.style.position = "relative";
  scroller.classList.add("overlay-scrolled");

  const rail = scroller.ownerDocument.createElement("input");
  rail.type = "range";
  rail.className = "overlay-scrollbar";
  rail.min = "0";
  rail.max = "100";
  rail.step = "any";
  rail.value = "0";
  rail.tabIndex = -1;
  rail.setAttribute("aria-hidden", "true");
  scroller.after(rail);

  const isSettings = scroller.classList.contains("lyrics-settings-scroll");
  const isAnimator = scroller.classList.contains("animator-panel-body");
  const unbind = bindOverlayScrollbar(scroller, rail, {
    alignTo: isSettings
      ? ".lyrics-settings-group, .settings-source-card"
      : undefined,
    observeContent: isSettings || isAnimator,
    observeSubtree: true,
    fadeEdges: isSettings,
    alignRight: true,
  });

  // React rewrites className on route/tab switches, which would drop the class.
  const restyled = new MutationObserver(() => {
    if (!scroller.classList.contains("overlay-scrolled"))
      scroller.classList.add("overlay-scrolled");
  });
  restyled.observe(scroller, { attributes: true, attributeFilter: ["class"] });

  return () => {
    unbind();
    restyled.disconnect();
    scroller.classList.remove("overlay-scrolled");
    rail.remove();
  };
}

/** Attaches overlay scrollbars to panel scrollers as they mount. */
export function installOverlayScrollbars(root: HTMLElement = document.body) {
  const attached = new Map<HTMLElement, () => void>();
  const sync = () => {
    for (const [scroller, detach] of attached)
      if (!scroller.isConnected) {
        detach();
        attached.delete(scroller);
      }
    for (const scroller of root.querySelectorAll<HTMLElement>(SCROLLERS)) {
      if (
        !attached.has(scroller) &&
        !scroller.classList.contains("overlay-scroll-content")
      )
        attached.set(scroller, attach(scroller));
    }
  };
  let pending = 0;
  const queueSync = () => {
    if (!pending)
      pending = requestAnimationFrame(() => {
        pending = 0;
        sync();
      });
  };
  const observer = new MutationObserver((records) => {
    let relevant = false;
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (node.nodeType === 1) {
          relevant = true;
          break;
        }
      }
      if (relevant) break;
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as HTMLElement;
        if (el.matches(SCROLLERS) || el.querySelector(SCROLLERS)) {
          relevant = true;
          break;
        }
      }
      if (relevant) break;
    }
    if (relevant) queueSync();
  });
  observer.observe(root, { childList: true, subtree: true });
  sync();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(pending);
    for (const detach of attached.values()) detach();
    attached.clear();
  };
}
