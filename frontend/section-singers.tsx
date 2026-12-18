import { useMemo, useRef, useState, type DragEvent } from "react";
import { GripVertical, X } from "lucide-react";
import { SuggestionInput } from "./suggestion-input";
import { artistNames, singerSeparator, voicesOf } from "./song-parts";
import { songCombinedVoices, type CreatorLine } from "./ttml-creator-model";

export interface SingerBox {
  id: number;
  original?: string;
  name: string;
}

export const singerBoxes = (singer?: string): SingerBox[] =>
  voicesOf(singer ?? "").map((name, id) => ({ id, name, original: name }));

/** The singers of a section as boxes to rename, reorder, remove and add. */
export function SectionSingers({
  boxes,
  lines,
  artists,
  onChange,
}: {
  boxes: SingerBox[];
  lines: CreatorLine[];
  artists: readonly string[];
  onChange: (boxes: SingerBox[]) => void;
}) {
  const [query, setQuery] = useState("");
  const options = useMemo(() => {
    const seen = new Set(boxes.map((box) => box.name.trim().toLowerCase()));
    const names: string[] = [];
    const include = (name?: string) => {
      if (!name) return;
      for (const value of [name, ...artistNames(name)]) {
        if (seen.has(value.toLowerCase())) continue;
        seen.add(value.toLowerCase());
        names.push(value);
      }
    };
    for (const line of lines) {
      if (line.singer) voicesOf(line.singer).forEach(include);
      include(line.sungBy);
      for (const unit of line.units) include(unit.sungBy);
    }
    artists.forEach(include);
    songCombinedVoices(lines).forEach(include);
    return names;
  }, [artists, boxes, lines]);
  const nextId = useRef(
    boxes.reduce((most, box) => Math.max(most, box.id + 1), 0),
  );
  const [drag, setDrag] = useState<number>();
  const [drop, setDrop] = useState<number>();
  const end = () => {
    setDrag(undefined);
    setDrop(undefined);
  };
  const move = (from: number, before: number) => {
    const next = boxes.slice();
    const [box] = next.splice(from, 1);
    next.splice(before > from ? before - 1 : before, 0, box);
    onChange(next);
  };
  const boundary = (event: DragEvent, index: number) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return index + Number(event.clientX > rect.left + rect.width / 2);
  };
  const add = (names: string[]) => {
    const seen = new Set(boxes.map((box) => box.name.trim().toLowerCase()));
    const next = [...boxes];
    for (const name of names) {
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      next.push({ id: nextId.current++, name });
    }
    onChange(next);
    setQuery("");
  };
  const names = boxes.map((box) => box.name);
  return (
    <div className="ttml-field ttml-singers" role="group" aria-label="Singers">
      Singers
      <div
        className="ttml-singer-list"
        onDragEnd={end}
        onDragOver={(event) => {
          if (drag === undefined) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (event.target === event.currentTarget) setDrop(boxes.length);
        }}
        onDrop={(event) => {
          if (drag === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          move(drag, drop ?? boxes.length);
          end();
        }}
      >
        {boxes.map(({ id, name }, index) => (
          <div
            key={id}
            className="ttml-singer-item"
            onDragOver={(event) => {
              if (drag !== undefined) setDrop(boundary(event, index));
            }}
          >
            <div
              className="ttml-singer-box"
              data-dragging={drag === index || undefined}
              data-drop={
                drop === index
                  ? "before"
                  : drop === boxes.length && index === boxes.length - 1
                    ? "after"
                    : undefined
              }
            >
              <button
                type="button"
                draggable
                className="ttml-singer-grip"
                aria-label={`Move ${name}`}
                title="Drag to reorder or use the left and right arrow keys"
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData(
                    "application/x-lyssna-singer",
                    String(id),
                  );
                  event.dataTransfer.setDragImage(
                    event.currentTarget.parentElement!,
                    12,
                    14,
                  );
                  setDrag(index);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                    return;
                  event.preventDefault();
                  move(
                    index,
                    event.key === "ArrowLeft"
                      ? Math.max(0, index - 1)
                      : index + 2,
                  );
                }}
              >
                <GripVertical size={14} />
              </button>
              <input
                aria-label={`Singer ${index + 1}`}
                dir="auto"
                value={name}
                spellCheck={false}
                style={{ width: `${Math.max(3, name.length + 1)}ch` }}
                onChange={(event) =>
                  onChange(
                    boxes.map((box) =>
                      box.id === id
                        ? { ...box, name: event.target.value }
                        : box,
                    ),
                  )
                }
              />
              <button
                type="button"
                aria-label={`Remove ${name}`}
                onClick={() => onChange(boxes.filter((box) => box.id !== id))}
              >
                <X size={13} />
              </button>
            </div>
            {index < boxes.length - 1 && (
              <span className="ttml-singer-separator">
                {singerSeparator(index + 1, names)}
              </span>
            )}
          </div>
        ))}
        <div
          className="ttml-singer-add"
          onDragOver={() => {
            if (drag !== undefined) setDrop(boxes.length);
          }}
        >
          <SuggestionInput
            name="newSinger"
            label="Add singer"
            placeholder="Add singer"
            openOnFocus
            value={query}
            options={options}
            onChange={setQuery}
            onChoose={(name) => add([name])}
            onCommitText={(text) => add(voicesOf(text))}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text/plain");
              if (event.currentTarget.value || !/[,\n&]/.test(text)) return;
              event.preventDefault();
              add(voicesOf(text.replace(/\r?\n/g, ", ")));
            }}
          />
        </div>
      </div>
      <small>Press Enter to add a singer. Drag to reorder.</small>
    </div>
  );
}
