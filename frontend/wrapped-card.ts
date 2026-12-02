import { rpc } from "./bridge";
import type { WrappedCard } from "./wrapped";

const WIDTH = 1080;
const HEIGHT = 1920;
const SIDE = 96;

type Colours = { background: string; accent: string };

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

function rounded(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  size: number,
) {
  const crop = Math.min(image.naturalWidth, image.naturalHeight);
  context.save();
  context.beginPath();
  context.roundRect(x, y, size, size, 28);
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

/** A portrait card to share, drawn as Spotify sizes its own: 1080 by 1920. */
export async function drawCard(card: WrappedCard, colours: Colours) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const type = (size: number, weight = 800) =>
    (context.font = `${weight} ${size}px ${font}`);

  context.fillStyle = colours.background;
  context.fillRect(0, 0, WIDTH, HEIGHT);
  const glow = context.createRadialGradient(WIDTH, 0, 0, WIDTH, 0, WIDTH * 1.3);
  glow.addColorStop(0, `${colours.accent}66`);
  glow.addColorStop(1, `${colours.accent}00`);
  context.fillStyle = glow;
  context.fillRect(0, 0, WIDTH, HEIGHT);

  const image = await picture(card.image);
  const layout = (top: number, draw: boolean) => {
    let y = top;
    context.textBaseline = "alphabetic";
    context.fillStyle = colours.accent;
    type(68, 900);
    for (const line of wrap(context, card.title, WIDTH - SIDE * 2, 2)) {
      draw && context.fillText(line, SIDE, y);
      y += 78;
    }
    y += 20;

    if (image) {
      const size = 600;
      if (draw) rounded(context, image, (WIDTH - size) / 2, y, size);
      y += size + 80;
    }

    const lists = card.sections.filter((section) => section.values.length > 2);
    const singles = card.sections.filter(
      (section) => section.values.length > 0 && section.values.length <= 2,
    );
    const column = (WIDTH - SIDE * 2 - 48) / 2;

    for (let at = 0; at < lists.length; at += 2) {
      let bottom = y;
      lists.slice(at, at + 2).forEach((section, side) => {
        const x = SIDE + side * (column + 48);
        let row = y;
        context.fillStyle = "#ffffffb3";
        type(32, 700);
        draw && context.fillText(fit(context, section.label, column), x, row);
        row += 64;
        section.values.slice(0, 5).forEach((value, place) => {
          context.fillStyle = colours.accent;
          type(40, 900);
          draw && context.fillText(`${place + 1}`, x, row);
          context.fillStyle = "#ffffff";
          type(40, 800);
          draw &&
            context.fillText(
              fit(context, value.text, column - 52),
              x + 52,
              row,
            );
          row += 60;
        });
        bottom = Math.max(bottom, row);
      });
      y = bottom + 40;
    }

    for (let at = 0; at < singles.length; at += 2) {
      let bottom = y;
      singles.slice(at, at + 2).forEach((section, side) => {
        const x = SIDE + side * (column + 48);
        let row = y;
        context.fillStyle = "#ffffffb3";
        type(32, 700);
        draw && context.fillText(fit(context, section.label, column), x, row);
        row += 20;
        for (const value of section.values) {
          const size = value.big ? 64 : 44;
          type(size, 900);
          context.fillStyle = value.big ? colours.accent : "#ffffff";
          for (const line of wrap(context, value.text, column, 2)) {
            row += size * 1.12;
            draw && context.fillText(line, x, row);
          }
        }
        bottom = Math.max(bottom, row);
      });
      y = bottom + 64;
    }
    return y;
  };
  // Centre the content between the top and the name at the foot.
  const used = layout(0, false);
  layout(Math.max(150, (HEIGHT - 160 - used) / 2 + 60), true);

  context.fillStyle = "#ffffff99";
  type(34, 900);
  context.textAlign = "center";
  context.fillText("LYSSNA", WIDTH / 2, HEIGHT - 90);
  return canvas.toDataURL("image/png");
}
