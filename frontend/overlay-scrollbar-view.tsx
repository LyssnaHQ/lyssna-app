import { memo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { bindOverlayScrollbar } from "./overlay-scrollbar";

export const OverlayScrollbar = memo(function OverlayScrollbar({
  scroll,
  label,
  browse,
  edgeSelector,
  contentKey,
  alignTo,
  observeContent = false,
  fadeEdges = false,
}: {
  scroll: RefObject<HTMLElement | null>;
  label: string;
  browse?(): void;
  edgeSelector?: string;
  contentKey?: unknown;
  alignTo?: string;
  observeContent?: boolean;
  fadeEdges?: boolean;
}) {
  const [edge, setEdge] = useState<HTMLElement | null>(null);
  const thumb = useRef<HTMLInputElement>(null);
  const browseRef = useRef(browse);
  browseRef.current = browse;

  useLayoutEffect(() => {
    if (!edgeSelector) return;
    const node = scroll.current;
    setEdge(
      node?.closest<HTMLElement>(edgeSelector) ?? node?.parentElement ?? null,
    );
  }, [scroll, edgeSelector]);

  useLayoutEffect(() => {
    const node = scroll.current;
    const rail = thumb.current;
    if (!node || !rail) return;
    return bindOverlayScrollbar(node, rail, {
      browse: () => browseRef.current?.(),
      symmetricEdge: Boolean(edge),
      alignTo,
      observeContent,
      fadeEdges,
    });
  }, [edge, scroll, contentKey, alignTo, observeContent, fadeEdges]);

  const rail = (
    <input
      ref={thumb}
      type="range"
      className="overlay-scrollbar"
      aria-label={label}
      min={0}
      max={100}
      step="any"
      defaultValue={0}
    />
  );
  return edgeSelector ? edge && createPortal(rail, edge) : rail;
});
