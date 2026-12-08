import * as engine from "./lyric-engine";
import type { Body, Rect } from "./space-gravity";

export const VISUALISER_BAR_FILL = 0.62;

/** The visualiser's bars as last drawn, as shares of its height, and how
 *  fast each is rising, so floating words can bounce off them. */
export type VisualiserFrame = {
  canvas: HTMLCanvasElement;
  heights: Float32Array;
  rise: Float32Array;
};

/** Collide the word's rotated box with the painted part of each nearby bar. */
export function collideWithVisualiser(
  body: Body,
  frame: VisualiserFrame,
  area: Rect,
) {
  const hit = engine.collideVisualiser(
    body.x,
    body.y,
    body.vx,
    body.vy,
    body.width,
    body.height,
    body.scale,
    body.angle,
    body.spin,
    frame.heights,
    frame.rise,
    frame.canvas.width,
    area.left,
    area.top,
    area.right,
    area.bottom,
  );
  if (!hit.length) return;
  body.y = hit[0];
  body.vx = hit[1];
  body.vy = hit[2];
  body.spin = hit[3];
}
