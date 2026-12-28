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

    if (fraction >= 1) {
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
    const endDist = Math.min(1, fraction) * total;
    if (endDist <= 0) return "";

    let cursor = 0;
    let path = "";
    for (let i = 0; i < SEGMENTS; i++) {
      const len = segLen[i];
      path += cubicCommand(
        { x: ptX[i], y: ptY[i] },
        { x: ptX[i] + hx[i], y: ptY[i] + hy[i] },
        { x: ptX[i + 1] - hx[i + 1], y: ptY[i + 1] - hy[i + 1] },
        { x: ptX[i + 1], y: ptY[i + 1] },
        len > 0 ? Math.min(1, (endDist - cursor) / len) : 1,
      );
      cursor += len;
      if (cursor >= endDist) break;
    }
    return path;
  }
}
