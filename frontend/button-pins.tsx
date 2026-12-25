import {
  ArrowRightToLine,
  Captions,
  Copy,
  Crosshair,
  Download,
  Eye,
  FileInput,
  Globe,
  History,
  ImageDown,
  Languages,
  Layers,
  ListChecks,
  type LucideIcon,
  Metronome,
  MicVocal,
  Music2,
  Pin,
  Redo2,
  RotateCcw,
  Rows3,
  Settings2,
  SlidersHorizontal,
  Tags,
  Timer,
  Trash2,
  Type,
  Undo2,
  Upload,
  Wand2,
  WandSparkles,
  WholeWord,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { CreatorButton } from "./creator-buttons";

// The icons these buttons have in the toolbars.
const ICONS: Record<CreatorButton, LucideIcon> = {
  saves: History,
  metadata: Tags,
  copy: Copy,
  genius: Globe,
  import: Upload,
  export: Download,
  instrumental: Music2,
  check: ListChecks,
  syncMode: WholeWord,
  calibrate: Metronome,
  romanization: Languages,
  undo: Undo2,
  redo: Redo2,
  clearTiming: RotateCcw,
  autoFetch: WandSparkles,
  source: FileInput,
  preview: Eye,
  seed: Wand2,
  clearDraft: Trash2,
  text: Type,
  brackets: Layers,
  split: Wand2,
  japanese: Languages,
  romanize: Languages,
  translate: Captions,
  zoomOut: ZoomOut,
  zoomIn: ZoomIn,
  everyLine: Rows3,
  follow: ArrowRightToLine,
  center: Crosshair,
  voice: MicVocal,
  logPitch: Music2,
  logVolume: SlidersHorizontal,
  exportImage: ImageDown,
  beat: Timer,
  colors: Settings2,
};

export function ButtonPins({
  label,
  buttons,
  unpinned,
  onPin,
}: {
  label: string;
  buttons: readonly (readonly [CreatorButton, string])[];
  unpinned: ReadonlySet<CreatorButton>;
  onPin: (ids: readonly CreatorButton[], on: boolean) => void;
}) {
  return (
    <div className="ttml-pins" role="group" aria-label={`${label} buttons`}>
      {buttons.map(([id, name]) => {
        const Icon = ICONS[id];
        const pinned = !unpinned.has(id);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={pinned}
            aria-label={name}
            title={pinned ? `Hide ${name}` : `Show ${name}`}
            onClick={() => onPin([id], !pinned)}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{name}</span>
            <Pin size={13} className="ttml-pin-mark" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
