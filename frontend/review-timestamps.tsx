import type { ReactNode } from "react";
import { rpc } from "./bridge";

const STAMP =
  /(?<![\d:])(?:\d{1,3}:)?\d{1,3}:[0-5]\d(?:[.,]\d{1,3})?(?![\d:])/g;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"`]+/gi;
const LINKABLE = [
  "lyssna.org",
  "spotify.com",
  "genius.com",
  "music.apple.com",
  "youtube.com",
] as const;

function reviewLink(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    value.includes("\\")
  )
    return;
  const host = url.hostname.toLowerCase();
  if (
    LINKABLE.some(
      (allowed) =>
        host === allowed ||
        (allowed !== "music.apple.com" && host.endsWith(`.${allowed}`)),
    )
  )
    return url.href;
}

// A sentence's closing punctuation or bracket isn't part of the link.
function linkText(token: string) {
  let text = token.replace(/[.,!?;:'’”]+$/u, "");
  for (const [open, close] of [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ]) {
    while (
      text.endsWith(close) &&
      text.split(close).length > text.split(open).length
    ) {
      text = text.slice(0, -1).replace(/[.,!?;:'’”]+$/u, "");
    }
  }
  return text;
}

export function TimestampText({
  body,
  seek,
  links = false,
}: {
  body: string;
  seek?: (ms: number) => void;
  links?: boolean;
}) {
  if (!seek && !links) return body;
  const pattern = links
    ? new RegExp(
        `(${URL_PATTERN.source})${seek ? `|${STAMP.source}` : ""}`,
        "gi",
      )
    : STAMP;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of body.matchAll(pattern)) {
    const start = match.index;
    const token = match[0];
    parts.push(body.slice(end, start));
    if (match[1]) {
      const text = linkText(token);
      const href = reviewLink(text);
      if (href)
        parts.push(
          <a
            key={start}
            href={href}
            rel="noopener noreferrer nofollow ugc"
            draggable={false}
            onClick={(event) => {
              event.preventDefault();
              void rpc("open_review_link", { url: href }).catch(() => {});
            }}
          >
            {text}
          </a>,
          token.slice(text.length),
        );
      else parts.push(token);
    } else if (seek) {
      const seconds = token
        .replace(",", ".")
        .split(":")
        .reduce((total, value) => total * 60 + Number(value), 0);
      parts.push(
        <button
          type="button"
          className="review-timestamp"
          key={start}
          title={`Jump to ${token}`}
          onClick={() => seek(Math.round(seconds * 1000))}
        >
          {token}
        </button>,
      );
    }
    end = start + token.length;
  }
  return [...parts, body.slice(end)];
}
