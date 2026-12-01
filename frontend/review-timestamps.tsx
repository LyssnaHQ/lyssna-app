const STAMP =
  /(?<![\d:])(?:\d{1,3}:)?\d{1,3}:[0-5]\d(?:[.,]\d{1,3})?(?![\d:])/g;

export function TimestampText({
  body,
  seek,
}: {
  body: string;
  seek?: (ms: number) => void;
}) {
  if (!seek) return body;
  const parts = [];
  let end = 0;
  for (const match of body.matchAll(STAMP)) {
    const start = match.index;
    const stamp = match[0];
    const seconds = stamp
      .replace(",", ".")
      .split(":")
      .reduce((total, value) => total * 60 + Number(value), 0);
    parts.push(
      body.slice(end, start),
      <button
        type="button"
        className="review-timestamp"
        key={start}
        title={`Jump to ${stamp}`}
        onClick={() => seek(Math.round(seconds * 1000))}
      >
        {stamp}
      </button>,
    );
    end = start + stamp.length;
  }
  return [...parts, body.slice(end)];
}
