import { useMemo, useRef, useState, type DragEvent } from "react";
import { GripVertical, X } from "lucide-react";
import { SuggestionInput } from "./suggestion-input";
import { SingerColor } from "./singer-color";
import {
  artistNames,
  singerList,
  singerSeparator,
  voicesOf,
} from "./song-parts";
import { songCombinedVoices, type CreatorLine } from "./ttml-creator-model";
import { resolveSongVoices } from "./voice-colors";
import {
  artistKey,
  rgbToHex,
  suggestVoiceColors,
  voiceKey,
} from "./voice-palette";
import {
  headingVoices,
  useStoredVoiceColors,
  useVoiceColorFetch,
} from "./voice-suggestions";

export interface SingerBox {
  id: number;
  original?: string;
  name: string;
  /** Null takes the picked colour away. */
  color?: string | null;
  /** Turns the suggested colour down, or takes it back. */
  automatic?: boolean;
}

export function boxColor(box: SingerBox, colors: ReadonlyMap<string, string>) {
  if (box.color !== undefined) return box.color;
  return (
    colors.get(voiceKey(box.name)) ??
    (box.original ? colors.get(voiceKey(box.original)) : undefined)
  );
}

export const singerBoxes = (singer?: string): SingerBox[] =>
  voicesOf(singer ?? "").map((name, id) => ({ id, name, original: name }));

/** The singers of a section as boxes to rename, reorder, remove and add. */
export function SectionSingers({
  boxes,
  lines,
  sectionIndex,
  artists,
  colors,
  uri,
  applySuggestions,
  reviewer,
  notify,
  onChange,
}: {
  boxes: SingerBox[];
  lines: CreatorLine[];
  sectionIndex: number;
  artists: readonly string[];
  colors: ReadonlyMap<string, string>;
  uri?: string;
  /** Off while reviewing, so a submission shows the colours it was sent with. */
  applySuggestions: boolean;
  reviewer: boolean;
  notify: (message: string, error?: boolean) => void;
  onChange: (boxes: SingerBox[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [editingColor, setEditingColor] = useState<number>();
  const active = boxes.find((box) => box.id === editingColor);
  const heading = singerList(
    boxes.map((box) => box.name.trim()).filter(Boolean),
  );
  const automatic = useMemo(() => {
    const sections = lines.flatMap((line, index) =>
      index === sectionIndex
        ? [{ section: line.part || "New", section_singer: heading }]
        : line.part
          ? [{ section: line.part, section_singer: line.singer }]
          : [],
    );
    const palette = new Map<string, string>();
    for (const line of resolveSongVoices(sections as never))
      for (const { name, rgb } of line.headingVoices ?? [])
        palette.set(voiceKey(name), rgbToHex(rgb));
    return palette;
  }, [lines, heading, sectionIndex]);
  const voices = useMemo(
    () => [
      ...headingVoices(lines.filter((_, index) => index !== sectionIndex)),
      ...boxes.map((box) => box.name.trim()).filter(Boolean),
    ],
    [lines, sectionIndex, boxes],
  );
  useVoiceColorFetch(voices);
  const { stored, dismissed } = useStoredVoiceColors(uri);
  const turnedDown = (box: SingerBox) =>
    box.automatic ?? dismissed.has(voiceKey(box.name));
  const suggestions = useMemo(() => {
    const picked = new Map(colors);
    const down = new Set(dismissed);
    for (const box of boxes) {
      const key = voiceKey(box.name);
      const color = boxColor(box, colors);
      if (color) picked.set(key, color);
      else picked.delete(key);
      if (box.automatic) down.add(key);
      else if (box.automatic === false) down.delete(key);
    }
    return suggestVoiceColors(voices, picked, stored, down);
  }, [voices, boxes, colors, stored, dismissed]);
  const severalVoices = new Set(voices.map(voiceKey)).size > 1;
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
  const recolor = (box: SingerBox, change: Partial<SingerBox>) =>
    onChange(
      boxes.map((each) => (each === box ? { ...each, ...change } : each)),
    );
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
        {boxes.map((box, index) => {
          const { id, name } = box;
          const color = boxColor(box, colors);
          const suggestion =
            !color && applySuggestions && !turnedDown(box)
              ? suggestions.get(voiceKey(name))
              : undefined;
          return (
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
                <button
                  type="button"
                  className="ttml-singer-swatch"
                  aria-label={`Color for ${name}`}
                  title={
                    suggestion
                      ? `Suggested for ${suggestion.from.join(" & ")}`
                      : `Choose a color for ${name} throughout this song`
                  }
                  data-suggested={!!suggestion || undefined}
                  aria-expanded={editingColor === id}
                  disabled={!name.trim()}
                  onClick={() =>
                    setEditingColor(editingColor === id ? undefined : id)
                  }
                >
                  <i
                    style={{
                      backgroundColor:
                        color ||
                        suggestion?.color ||
                        automatic.get(voiceKey(name)) ||
                        "#ffffff",
                    }}
                  />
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
          );
        })}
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
      {active && (
        <SingerColor
          key={active.id}
          name={active.name}
          color={boxColor(active, colors)}
          automatic={automatic.get(voiceKey(active.name)) || "#ffffff"}
          suggestion={suggestions.get(voiceKey(active.name))}
          suggested={
            applySuggestions &&
            !boxColor(active, colors) &&
            !turnedDown(active) &&
            suggestions.has(voiceKey(active.name))
          }
          artist={
            reviewer && severalVoices && artistNames(active.name).length === 1
              ? {
                  name: artistNames(active.name)[0],
                  stored: stored.get(artistKey(artistNames(active.name)[0])),
                }
              : undefined
          }
          notify={notify}
          onChange={(color) => recolor(active, { color, automatic: false })}
          onReset={() =>
            recolor(active, {
              color: null,
              automatic: !boxColor(active, colors),
            })
          }
          onClose={() => setEditingColor(undefined)}
        />
      )}
      <small>
        {active
          ? "This color applies throughout the song."
          : "Press Enter to add a singer. Drag to reorder. Click a color to edit it."}
      </small>
    </div>
  );
}
