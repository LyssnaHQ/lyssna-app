type Point = { x: number; y: number };
const SEGMENTS = 6;
const KNOTS = SEGMENTS - 1;
const COUPLING = 0.78;
const SPRING_FREQ = 4 * 2 * Math.PI;
const SPRING_DAMP = 0.57;
const SPRING_C = Math.sqrt(1 - SPRING_DAMP * SPRING_DAMP);

function bezierAt(
  sx: number,
  sy: number,
  fx: number,
  fy: number,
  s2x: number,
  s2y: number,
  ex: number,
  ey: number,
  t: number,
) {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  const w0 = u2 * u;
  const w1 = 3 * u2 * t;
  const w2 = 3 * u * t2;
  const w3 = t2 * t;
  return [
    w0 * sx + w1 * fx + w2 * s2x + w3 * ex,
    w0 * sy + w1 * fy + w2 * s2y + w3 * ey,
  ] as const;
}

const pairXY = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;

export function interpolatePoint(a: Point, b: Point, fraction: number): Point {
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

/** A cubic prefix that starts where the existing stroke ends. */
export function cubicCommand(
  start: Point,
  first: Point,
  second: Point,
  end: Point,
  fraction: number,
) {
  if (fraction <= 0) return "";
  if (fraction >= 1)
    return `C${pairXY(first.x, first.y)} ${pairXY(second.x, second.y)} ${pairXY(end.x, end.y)}`;
  const left = interpolatePoint(start, first, fraction);
  const middle = interpolatePoint(first, second, fraction);
  const right = interpolatePoint(second, end, fraction);
  const control = interpolatePoint(left, middle, fraction);
  const tip = interpolatePoint(
    control,
    interpolatePoint(middle, right, fraction),
    fraction,
  );
  return `C${pairXY(left.x, left.y)} ${pairXY(control.x, control.y)} ${pairXY(tip.x, tip.y)}`;
}

/** Sub-cubic from `from` to `to` (both in [0, 1]) via de Casteljau splitting. */
function cubicSubSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  from: number,
  to: number,
) {
  // Split off [0, to] first, then take [from/to, 1] of that prefix.
  let ax0 = x0,
    ay0 = y0,
    ax1 = x1,
    ay1 = y1,
    ax2 = x2,
    ay2 = y2,
    ax3 = x3,
    ay3 = y3;
  if (to < 1) {
    const l1x = ax0 + (ax1 - ax0) * to,
      l1y = ay0 + (ay1 - ay0) * to;
    const mx = ax1 + (ax2 - ax1) * to,
      my = ay1 + (ay2 - ay1) * to;
    const r1x = ax2 + (ax3 - ax2) * to,
      r1y = ay2 + (ay3 - ay2) * to;
    const l2x = l1x + (mx - l1x) * to,
      l2y = l1y + (my - l1y) * to;
    const r2x = mx + (r1x - mx) * to,
      r2y = my + (r1y - my) * to;
    ax1 = l1x;
    ay1 = l1y;
    ax2 = l2x;
    ay2 = l2y;
    ax3 = l2x + (r2x - l2x) * to;
    ay3 = l2y + (r2y - l2y) * to;
  }
  if (from > 0) {
    const t = from / Math.max(1e-9, to);
    const l1x = ax0 + (ax1 - ax0) * t,
      l1y = ay0 + (ay1 - ay0) * t;
    const mx = ax1 + (ax2 - ax1) * t,
      my = ay1 + (ay2 - ay1) * t;
    const r1x = ax2 + (ax3 - ax2) * t,
      r1y = ay2 + (ay3 - ay2) * t;
    const l2x = l1x + (mx - l1x) * t,
      l2y = l1y + (my - l1y) * t;
    const r2x = mx + (r1x - mx) * t,
      r2y = my + (r1y - my) * t;
    ax0 = l2x + (r2x - l2x) * t;
    ay0 = l2y + (r2y - l2y) * t;
    ax1 = r2x;
    ay1 = r2y;
    ax2 = r1x;
    ay2 = r1y;
  }
  return {
    start: `${pairXY(ax0, ay0)}`,
    cmd: `C${pairXY(ax1, ay1)} ${pairXY(ax2, ay2)} ${pairXY(ax3, ay3)}`,
  };
}

/** Neighbouring spring knots pass motion along the trail while the ends
 *  stay fixed to the ink. The original curve is its resting shape. */
export class GravityLinkTrail {
  private initialized = false;
  private kx = new Float64Array(KNOTS);
  private ky = new Float64Array(KNOTS);
  private vx = new Float64Array(KNOTS);
  private vy = new Float64Array(KNOTS);
  private restX = new Float64Array(SEGMENTS + 1);
  private restY = new Float64Array(SEGMENTS + 1);
  private ptX = new Float64Array(SEGMENTS + 1);
  private ptY = new Float64Array(SEGMENTS + 1);
  private hx = new Float64Array(SEGMENTS + 1);
  private hy = new Float64Array(SEGMENTS + 1);
  private segLen = new Float64Array(SEGMENTS);

  draw(
    start: Point,
    first: Point,
    second: Point,
    end: Point,
    out: number,
    into: number,
    dt: number,
    fraction: number,
    trim = 0,
  ) {
    const { restX, restY, ptX, ptY, kx, ky, vx, vy, hx, hy, segLen } = this;
    for (let i = 0; i <= SEGMENTS; i++) {
      const [rx, ry] = bezierAt(
        start.x,
        start.y,
        first.x,
        first.y,
        second.x,
        second.y,
        end.x,
        end.y,
        i / SEGMENTS,
      );
      restX[i] = rx;
      restY[i] = ry;
    }
    if (!this.initialized) {
      this.initialized = true;
      for (let i = 0; i < KNOTS; i++) {
        kx[i] = restX[i + 1];
        ky[i] = restY[i + 1];
        vx[i] = 0;
        vy[i] = 0;
      }
    }
    ptX[0] = start.x;
    ptY[0] = start.y;
    for (let i = 0; i < KNOTS; i++) {
      ptX[i + 1] = kx[i];
      ptY[i + 1] = ky[i];
    }
    ptX[SEGMENTS] = end.x;
    ptY[SEGMENTS] = end.y;

    const slack = Math.max(
      4,
      Math.min(56, Math.hypot(end.x - start.x, end.y - start.y) * 0.21),
    );
    const q = Math.exp(-SPRING_DAMP * SPRING_FREQ * dt);
    const theta = dt * SPRING_FREQ * SPRING_C;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const z = sinT / SPRING_C;
    const yFac = sinT / (SPRING_FREQ * SPRING_C);
    const posCoeff = cosT + z * SPRING_DAMP;
    const velCoeff = cosT - z * SPRING_DAMP;
    const zf = z * SPRING_FREQ;

    for (let index = 1; index < SEGMENTS; index++) {
      const k = index - 1;
      const bx = restX[index],
        by = restY[index];
      const gx =
        bx +
        (COUPLING *
          (ptX[index - 1] + ptX[index + 1] - restX[index - 1] - restX[index + 1])) /
          2;
      const gy =
        by +
        (COUPLING *
          (ptY[index - 1] + ptY[index + 1] - restY[index - 1] - restY[index + 1])) /
          2;
      const ox = kx[k] - gx;
      const oy = ky[k] - gy;
      let nx = (ox * posCoeff + vx[k] * yFac) * q + gx;
      let ny = (oy * posCoeff + vy[k] * yFac) * q + gy;
      let nvx = (vx[k] * velCoeff - ox * zf) * q;
      let nvy = (vy[k] * velCoeff - oy * zf) * q;
      const dx = nx - bx,
        dy = ny - by;
      const offset = Math.hypot(dx, dy);
      if (offset > slack) {
        const s = slack / offset;
        nx = bx + dx * s;
        ny = by + dy * s;
        nvx *= 0.5;
        nvy *= 0.5;
      }
      kx[k] = nx;
      ky[k] = ny;
      vx[k] = nvx;
      vy[k] = nvy;
    }
    for (let i = 0; i < KNOTS; i++) {
      ptX[i + 1] = kx[i];
      ptY[i + 1] = ky[i];
    }

    for (let index = 0; index <= SEGMENTS; index++) {
      if (index === 0 || index === SEGMENTS) {
        const other = index === 0 ? 1 : SEGMENTS - 1;
        const angle = index === 0 ? out : into;
        const reach =
          Math.hypot(ptX[other] - ptX[index], ptY[other] - ptY[index]) / 3;
        hx[index] = Math.cos(angle) * reach;
        hy[index] = Math.sin(angle) * reach;
      } else {
        const dx = ptX[index + 1] - ptX[index - 1];
        const dy = ptY[index + 1] - ptY[index - 1];
        const dPrev = Math.hypot(
          ptX[index] - ptX[index - 1],
          ptY[index] - ptY[index - 1],
        );
        const dNext = Math.hypot(
          ptX[index + 1] - ptX[index],
          ptY[index + 1] - ptY[index],
        );
        const reach = 0.48 * Math.min(dPrev, dNext);
        const gain = Math.min(1 / 6, reach / (Math.hypot(dx, dy) || 1));
        hx[index] = dx * gain;
        hy[index] = dy * gain;
      }
    }

    if (trim <= 0 && fraction >= 1) {
      let path = "";
      for (let i = 0; i < SEGMENTS; i++) {
        path += `C${pairXY(ptX[i] + hx[i], ptY[i] + hy[i])} ${pairXY(ptX[i + 1] - hx[i + 1], ptY[i + 1] - hy[i + 1])} ${pairXY(ptX[i + 1], ptY[i + 1])}`;
      }
      return path;
    }

    let total = 0;
    for (let i = 0; i < SEGMENTS; i++) {
      const len = Math.hypot(ptX[i + 1] - ptX[i], ptY[i + 1] - ptY[i]);
      segLen[i] = len;
      total += len;
    }
    const startDist = Math.max(0, trim) * total;
    const endDist = Math.min(1, fraction) * total;
    if (endDist <= startDist) return "";

    let cursor = 0;
    let path = "";
    let started = trim <= 0;
    for (let i = 0; i < SEGMENTS; i++) {
      const len = segLen[i];
      const segEnd = cursor + len;
      if (segEnd > startDist && cursor < endDist) {
        const fromT = len > 0 ? Math.max(0, (startDist - cursor) / len) : 0;
        const toT = len > 0 ? Math.min(1, (endDist - cursor) / len) : 1;
        const sub = cubicSubSegment(
          ptX[i],
          ptY[i],
          ptX[i] + hx[i],
          ptY[i] + hy[i],
          ptX[i + 1] - hx[i + 1],
          ptY[i + 1] - hy[i + 1],
          ptX[i + 1],
          ptY[i + 1],
          fromT,
          toT,
        );
        if (!started) {
          path += `M${sub.start}`;
          started = true;
        }
        path += sub.cmd;
      }
      cursor = segEnd;
      if (cursor >= endDist) break;
    }
    return path;
  }
}
