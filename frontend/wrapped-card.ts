import { rpc } from "./bridge";
import type { WrappedCard } from "./wrapped";
import { MIC_PATHS, MIC_SCALE } from "./brand";

const WIDTH = 1080;
const HEIGHT = 1920;
const SIDE = 80;
const COLUMN = 485;
const ART_BOTTOM = 960;

export type CardStyle = {
  background: string;
  accent: string;
  /** The year's colours, swirled behind the artwork. */
  palette: string[];
  /** Artwork for the card's names, such as its top song's cover. */
  art: string[];
  shape: "square" | "collage" | "circle";
};

async function picture(url?: string) {
  if (!url) return null;
  try {
    // Pictures come through Lyssna so the canvas can still be saved.
    const data = await rpc<string>("wrapped_image", { url });
    if (typeof data !== "string") return null;
    const image = new Image();
    image.src = data;
    await image.decode();
    return image;
  } catch {
    return null;
  }
}

function fit(context: CanvasRenderingContext2D, text: string, width: number) {
  if (context.measureText(text).width <= width) return text;
  let cut = text;
  while (cut.length > 1 && context.measureText(`${cut}…`).width > width)
    cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

function wrap(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
  most: number,
) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > most) {
    const kept = lines.slice(0, most);
    kept[most - 1] = fit(context, lines.slice(most - 1).join(" "), width);
    return kept;
  }
  return lines;
}

function cover(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  size: number,
  round: boolean,
) {
  const crop = Math.min(image.naturalWidth, image.naturalHeight);
  context.save();
  context.beginPath();
  if (round) context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  else context.rect(x, y, size, size);
  context.clip();
  context.drawImage(
    image,
    (image.naturalWidth - crop) / 2,
    (image.naturalHeight - crop) / 2,
    crop,
    crop,
    x,
    y,
    size,
    size,
  );
  context.restore();
}

/** Blurred rings of the year's colours, a different swirl for each card. */
function swirl(
  context: CanvasRenderingContext2D,
  palette: string[],
  seed: number,
) {
  let state = seed * 9301 + 49297;
  const random = () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
  const colours = palette.length ? palette : ["#a1a2f7", "#cded74"];
  context.save();
  context.filter = "blur(34px)";
  context.fillStyle = colours[0];
  context.fillRect(-60, -60, WIDTH + 120, ART_BOTTOM + 120);
  const centre = { x: WIDTH * (0.3 + random() * 0.4), y: 420 + random() * 160 };
  for (let ring = 16; ring > 0; ring--) {
    context.strokeStyle = colours[ring % colours.length];
    context.lineWidth = 46 + random() * 60;
    context.beginPath();
    context.ellipse(
      centre.x + (random() - 0.5) * 120,
      centre.y + (random() - 0.5) * 80,
      ring * 70,
      ring * 42,
      -0.3 + random() * 0.6,
      0,
      Math.PI * 2,
    );
    context.stroke();
  }
  context.restore();
}

/** The app mark, a disc in the card's colour with the mic cut out. */
function mark(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  disc: string,
  glyph: string,
) {
  context.save();
  context.fillStyle = disc;
  context.beginPath();
  context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  context.fill();
  context.translate(x + size / 2, y + size / 2);
  context.scale(size * MIC_SCALE, size * MIC_SCALE);
  context.translate(-13.41, -11.52);
  context.strokeStyle = glyph;
  context.lineWidth = 2.8;
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const path of MIC_PATHS) context.stroke(new Path2D(path));
  context.beginPath();
  context.arc(16, 7, 5, 0, Math.PI * 2);
  context.stroke();
  context.restore();
}

/** Plain words with their numbers set bold, as "Top 0.05% fan". */
function figures(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  font: string,
) {
  let at = x;
  for (const part of text.split(/(\s+)/)) {
    context.font = `${/\d/.test(part) ? 800 : 500} ${size}px ${font}`;
    context.fillText(part, at, y);
    at += context.measureText(part).width;
  }
}

/** A portrait card to share, 1080 by 1920: artwork over a swirl of the
 * year's colours, then labelled values in two columns. */
export async function drawCard(card: WrappedCard, style: CardStyle, seed = 0) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const type = (size: number, weight = 800) =>
    (context.font = `${weight} ${size}px ${font}`);

  context.fillStyle = style.background;
  context.fillRect(0, 0, WIDTH, HEIGHT);
  swirl(context, style.palette, seed + 1);
  const fade = context.createLinearGradient(0, ART_BOTTOM - 220, 0, ART_BOTTOM);
  fade.addColorStop(0, `${style.background}00`);
  fade.addColorStop(1, style.background);
  context.fillStyle = fade;
  context.fillRect(0, ART_BOTTOM - 220, WIDTH, 220);
  context.fillStyle = style.background;
  context.fillRect(0, ART_BOTTOM, WIDTH, HEIGHT - ART_BOTTOM);

  const images = (await Promise.all(style.art.map(picture))).filter(
    (image): image is HTMLImageElement => !!image,
  );
  context.shadowColor = "#00000066";
  context.shadowBlur = 40;
  if (style.shape === "collage" && images.length >= 2) {
    const spots = [
      [40, 168],
      [656, 104],
      [388, 474],
    ];
    images
      .slice(0, 3)
      .forEach((image, at) =>
        cover(context, image, spots[at][0], spots[at][1], 390, false),
      );
  } else if (images[0]) {
    const round = style.shape === "circle";
    const size = round ? 750 : 640;
    cover(
      context,
      images[0],
      (WIDTH - size) / 2,
      round ? 105 : 150,
      size,
      round,
    );
  }
  context.shadowColor = "transparent";

  context.fillStyle = style.accent;
  context.textBaseline = "alphabetic";
  const sections = card.sections.filter((section) => section.values.length);
  const lists = sections.filter((section) => section.values.length > 2);
  const singles = sections.filter((section) => section.values.length <= 2);
  let y = lists.length ? 1030 : 1110;

  for (let at = 0; at < lists.length; at += 2) {
    let bottom = y;
    lists.slice(at, at + 2).forEach((section, side) => {
      const x = SIDE + side * COLUMN;
      let row = y;
      type(36, 500);
      context.fillText(fit(context, section.label, COLUMN - 40), x, row);
      row += 66;
      section.values.slice(0, 5).forEach((value, place) => {
        type(44, 800);
        context.fillText(`${place + 1}`, x, row);
        context.fillText(fit(context, value.text, COLUMN - 100), x + 48, row);
        row += 62;
      });
      bottom = Math.max(bottom, row);
    });
    y = bottom + 50;
  }

  for (let at = 0; at < singles.length; at += 2) {
    let bottom = y;
    const row = singles.slice(at, at + 2);
    const wide = row.length === 1 && at + 1 >= singles.length;
    row.forEach((section, side) => {
      const x = SIDE + side * COLUMN;
      const width = wide ? WIDTH - SIDE * 2 : COLUMN - 40;
      let line = y;
      type(36, 500);
      context.fillText(fit(context, section.label, width), x, line);
      line += 14;
      const [main, ...rest] = section.values;
      type(68, 900);
      for (const text of wrap(context, main.text, width, 2)) {
        line += 76;
        context.fillText(text, x, line);
      }
      for (const value of rest) {
        line += 58;
        type(38, 600);
        figures(context, fit(context, value.text, width), x, line, 38, font);
      }
      bottom = Math.max(bottom, line);
    });
    y = bottom + 96;
  }

  mark(context, SIDE, HEIGHT - 168, 96, style.accent, style.background);
  type(64, 900);
  context.fillText("LYSSNA", SIDE + 120, HEIGHT - 96);
  type(40, 800);
  context.textAlign = "right";
  context.fillText("LYSSNA.ORG", WIDTH - SIDE, HEIGHT - 100);
  return canvas.toDataURL("image/png");
}
