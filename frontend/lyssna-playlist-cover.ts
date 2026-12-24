import { MIC_PATHS } from "./brand";
import type { PlaylistKind } from "./lyssna-playlists";

const PALETTES: Record<
  PlaylistKind,
  { accent: string; light: string; mid: string; dark: string }
> = {
  submissions: {
    accent: "#61f5b9",
    light: "#19654f",
    mid: "#0c2826",
    dark: "#091415",
  },
  contributions: {
    accent: "#c6acff",
    light: "#65469b",
    mid: "#291e48",
    dark: "#120e21",
  },
  reviewed: {
    accent: "#ffcc78",
    light: "#975020",
    mid: "#402212",
    dark: "#1d100c",
  },
  combined: {
    accent: "#80dcff",
    light: "#205f9e",
    mid: "#102b50",
    dark: "#080f21",
  },
};
const TITLES: Record<PlaylistKind, string[]> = {
  submissions: ["Submissions"],
  contributions: ["Contributions"],
  reviewed: ["Reviewed"],
  combined: ["Contributions", "& Reviews"],
};
const TURN = Math.PI * 2;

function drawMotif(ctx: CanvasRenderingContext2D, kind: PlaylistKind) {
  const { accent, mid } = PALETTES[kind];
  ctx.save();
  ctx.translate(850, kind === "combined" ? 114 : 138);
  if (kind === "combined") ctx.scale(0.85, 0.85);
  ctx.lineWidth = 2;
  ctx.strokeStyle = ctx.fillStyle = accent;
  for (let ring = 13; ring >= 0; ring--) {
    const radius = 116 + ring * 18;
    ctx.globalAlpha = ring === 13 ? 0.42 : 0.16;
    ctx.beginPath();
    if (kind === "contributions") {
      const side = radius * 1.56;
      ctx.roundRect(
        -side / 2 - ring * 3,
        -side / 2 + ring * 3,
        side,
        side,
        radius * 0.24,
      );
    } else if (kind === "combined") {
      for (const x of [-52, 52]) {
        ctx.moveTo(x + radius * 0.85, 0);
        ctx.arc(x, 0, radius * 0.85, 0, TURN);
      }
    } else if (kind === "reviewed") {
      for (let step = 0; step < 360; step++) {
        const angle = (step * Math.PI) / 180;
        const scalloped = radius * (0.96 + 0.04 * Math.cos(12 * angle));
        ctx.lineTo(scalloped * Math.cos(angle), scalloped * Math.sin(angle));
      }
      ctx.closePath();
    } else ctx.arc(0, 0, radius, 0, TURN);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 16;
  ctx.lineCap = ctx.lineJoin = "round";
  if (kind === "contributions") {
    ctx.fill(new Path2D("M-72 0 L0 -42 L72 0 L0 42 Z"));
    ctx.stroke(new Path2D("M-68 35 L0 75 L68 35"));
  } else if (kind === "combined") {
    for (const x of [-40, 40]) {
      ctx.beginPath();
      ctx.arc(x, 0, 54, 0, TURN);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 88, 0, TURN);
    ctx.fill();
    if (kind === "reviewed") {
      ctx.strokeStyle = mid;
      ctx.stroke(new Path2D("M-38 0 L-10 28 L42 -28"));
    } else {
      ctx.fillStyle = mid;
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, TURN);
      ctx.fill();
    }
  }
  ctx.restore();
}

async function loadAvatar(address: string) {
  const url = new URL(address);
  // The plain picture is cached without the headers a canvas needs.
  url.searchParams.set("cover", "1");
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url.href;
  await Promise.race([
    image.decode(),
    new Promise((_, reject) => window.setTimeout(reject, 8000)),
  ]);
  return image;
}

/** The playlist's square cover, as a base64 JPEG. */
export async function playlistCover(
  kind: PlaylistKind,
  username: string,
  order: string,
  filter: string,
  avatarUrl?: string,
) {
  const avatar =
    avatarUrl && (await loadAvatar(avatarUrl).catch(() => undefined));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Cannot prepare the image.");
  const { accent, light, mid, dark } = PALETTES[kind];
  const background = ctx.createRadialGradient(850, 138, 10, 850, 138, 1024);
  background.addColorStop(0, light);
  background.addColorStop(0.62, mid);
  background.addColorStop(1, dark);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 1024, 1024);
  drawMotif(ctx, kind);

  ctx.save();
  ctx.translate(66, 68);
  ctx.scale(4, 4);
  ctx.lineWidth = 2;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = accent;
  for (const path of MIC_PATHS) ctx.stroke(new Path2D(path));
  ctx.beginPath();
  ctx.arc(16, 7, 5, 0, TURN);
  ctx.stroke();
  ctx.restore();

  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const label = (
    text: string,
    x: number,
    y: number,
    size: number,
    weight: number,
    color: string,
  ) => {
    const room = 948 - x;
    const font = (px: number) => `${weight} ${px}px ${family}`;
    ctx.font = font(size);
    const { width } = ctx.measureText(text);
    if (width > room) ctx.font = font((size * room) / width);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, room);
  };
  label("Lyssna", 176, 139, 68, 750, "#fff");
  const title = TITLES[kind];
  const size = title.length > 1 ? 118 : 148;
  title.forEach((line, at) =>
    label(line, 70, 591 - (title.length - 1 - at) * 123, size, 800, "#fff"),
  );
  if (avatar) {
    const side = Math.min(avatar.naturalWidth, avatar.naturalHeight);
    ctx.save();
    ctx.beginPath();
    ctx.arc(128, 678, 52, 0, TURN);
    ctx.clip();
    ctx.drawImage(
      avatar,
      (avatar.naturalWidth - side) / 2,
      (avatar.naturalHeight - side) / 2,
      side,
      side,
      76,
      626,
      104,
      104,
    );
    ctx.restore();
  }
  ctx.textBaseline = "middle";
  label(`@${username}`, avatar ? 202 : 76, 678, 82, 700, accent);
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff38";
  ctx.fillRect(76, 792, 872, 2);
  label(order, 76, 878, 52, 700, "#fff");
  if (filter) label(filter, 76, 948, 45, 500, "#ffffffbf");
  return canvas.toDataURL("image/jpeg", 0.92).split(",")[1];
}
