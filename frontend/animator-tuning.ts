import * as engine from "./lyric-engine";

export type AnimatorPreset = "Lyssna" | "AppleStyle" | "Legacy" | "Bouncy" | "Custom";
export type AnimatorDetail = "Basic" | "Advanced" | "Full" | "Full + Extras";
export const ANIMATOR_PRESETS: AnimatorPreset[] = [
  "Lyssna",
  "AppleStyle",
  "Bouncy",
  "Legacy",
  "Custom",
];
export const ANIMATOR_PRESET_LABELS: Record<AnimatorPreset, string> = {
  Lyssna: "Lyssna (Default)",
  AppleStyle: "Apple Music Style",
  Bouncy: "Bouncy Lyrics",
  Legacy: "Lyssna (Legacy)",
  Custom: "Custom",
};
export const ANIMATOR_DETAILS: AnimatorDetail[] = [
  "Basic",
  "Advanced",
  "Full",
  "Full + Extras",
];
export type AnimatorParameterId =
  | "wordPeakScale"
  | "letterPeakScale"
  | "verticalStrength"
  | "glowStrength"
  | "blurStrength"
  | "scaleFrequency"
  | "scaleDamping"
  | "verticalFrequency"
  | "verticalDamping"
  | "glowFrequency"
  | "glowDamping";
export interface AnimatorParameter {
  id: AnimatorParameterId;
  group: string;
  level: AnimatorDetail;
  label: string;
  description: string;
  min: number;
  max: number;
  step: number;
  /** Typed values may go past the slider, within these bounds. */
  typedMin: number;
  typedMax: number;
  unit?: string;
  defaultValue: number;
}
export const ANIMATOR_PARAMETERS: readonly AnimatorParameter[] = Object.freeze(
  JSON.parse(engine.animatorParameters()) as AnimatorParameter[],
);
export type AnimatorValues = Record<AnimatorParameterId, number>;
export interface SavedAnimatorPreset {
  id: string;
  name: string;
  values: AnimatorValues;
}
/** What settings keep for the animator. */
export interface AnimatorSettings {
  preset?: AnimatorPreset;
  detail?: AnimatorDetail;
  custom?: Partial<AnimatorValues>;
  saved?: SavedAnimatorPreset[];
  selected?: string | null;
}
export const ANIMATOR_DEFAULTS: Readonly<AnimatorValues> = Object.freeze(
  JSON.parse(engine.resolveAnimatorValues("Lyssna", "")) as AnimatorValues,
);
export const LEGACY_ANIMATOR_VALUES: Readonly<AnimatorValues> = Object.freeze(
  JSON.parse(engine.resolveAnimatorValues("Legacy", "")) as AnimatorValues,
);

/** Clamps a typed value to its bounds at four decimals. */
export function animatorValue(id: AnimatorParameterId, value: unknown) {
  return engine.animatorValue(
    id,
    typeof value === "number" ? value : Number.NaN,
  );
}

/** Known, finite values only. */
export function cleanAnimatorValues(input: unknown): Partial<AnimatorValues> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  return JSON.parse(
    engine.cleanAnimatorValues(JSON.stringify(input)),
  ) as Partial<AnimatorValues>;
}

export function cleanSavedPresets(input: unknown): SavedAnimatorPreset[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((preset) =>
    preset &&
    typeof preset === "object" &&
    typeof preset.id === "string" &&
    typeof preset.name === "string"
      ? [
          {
            id: preset.id,
            name: preset.name,
            values: {
              ...ANIMATOR_DEFAULTS,
              ...cleanAnimatorValues(preset.values),
            },
          },
        ]
      : [],
  );
}

export const presetOf = (settings: AnimatorSettings = {}): AnimatorPreset =>
  ANIMATOR_PRESETS.includes(settings.preset as AnimatorPreset)
    ? settings.preset!
    : "Lyssna";

/** The values the animator plays. */
export function animatorValues(
  settings: AnimatorSettings = {},
): AnimatorValues {
  const preset = presetOf(settings);
  return JSON.parse(
    engine.resolveAnimatorValues(
      preset,
      preset === "Custom" && settings.custom
        ? JSON.stringify(settings.custom)
        : "",
    ),
  ) as AnimatorValues;
}

export const idleScale = (_settings: AnimatorSettings = {}) => 1;

/** Choosing Custom the first time copies the values playing now. */
export function choosePreset(
  settings: AnimatorSettings,
  preset: AnimatorPreset,
): AnimatorSettings {
  const custom =
    preset === "Custom" && !Object.keys(settings.custom ?? {}).length
      ? animatorValues(settings)
      : settings.custom;
  return { ...settings, preset, custom };
}

/** Editing a value switches to Custom. */
export function setValue(
  settings: AnimatorSettings,
  id: AnimatorParameterId,
  value: number,
): AnimatorSettings {
  const base =
    presetOf(settings) === "Custom"
      ? settings
      : choosePreset(settings, "Custom");
  return {
    ...base,
    preset: "Custom",
    custom: { ...base.custom, [id]: animatorValue(id, value) },
  };
}

export const resetValues = (settings: AnimatorSettings): AnimatorSettings => ({
  ...settings,
  custom: { ...ANIMATOR_DEFAULTS },
});

/** The saved-preset list's built-in entry: Lyssna (Default)'s values. */
export const DEFAULT_PRESET_ID = "default";

export function loadPreset(
  settings: AnimatorSettings,
  id: string,
): AnimatorSettings {
  if (id === DEFAULT_PRESET_ID)
    return {
      ...settings,
      preset: "Custom",
      custom: { ...ANIMATOR_DEFAULTS },
      selected: id,
    };
  const preset = cleanSavedPresets(settings.saved).find(
    (item) => item.id === id,
  );
  if (!preset) return settings;
  return {
    ...settings,
    preset: "Custom",
    custom: { ...ANIMATOR_DEFAULTS, ...cleanAnimatorValues(preset.values) },
    selected: id,
  };
}

const newId = () =>
  `animator-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Saves Custom tuning under a name; a matching name is overwritten. */
export function savePreset(
  settings: AnimatorSettings,
  name: string,
): AnimatorSettings {
  const trimmed = name.trim();
  if (!trimmed) return settings;
  const presets = cleanSavedPresets(settings.saved);
  const existing = presets.find(
    (item) => item.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
  );
  const values = {
    ...ANIMATOR_DEFAULTS,
    ...cleanAnimatorValues(settings.custom),
  };
  const id = existing?.id ?? newId();
  return {
    ...settings,
    saved: existing
      ? presets.map((item) =>
          item.id === id ? { id, name: trimmed, values } : item,
        )
      : [...presets, { id, name: trimmed, values }],
    selected: id,
  };
}

export function deletePreset(
  settings: AnimatorSettings,
  id: string,
): AnimatorSettings {
  return {
    ...settings,
    saved: cleanSavedPresets(settings.saved).filter((item) => item.id !== id),
    selected: settings.selected === id ? null : settings.selected,
  };
}

/** The fork's share code: `SLP1:<name>|v1,v2,…` in parameter order. */
export function shareCode(name: string, source: unknown): string {
  const json =
    source && typeof source === "object" && !Array.isArray(source)
      ? JSON.stringify(source)
      : "null";
  return engine.shareAnimatorCode(name, json);
}

/** Imports a share code as a new saved preset and loads it. */
export function importCode(
  settings: AnimatorSettings,
  code: string,
): { settings: AnimatorSettings; name: string } {
  const parsed = JSON.parse(engine.parseAnimatorCode(code)) as
    | { error: string }
    | { name: string; values: AnimatorValues };
  if ("error" in parsed) throw new Error(parsed.error);
  const saved = cleanSavedPresets(settings.saved);
  const taken = new Set(saved.map((preset) => preset.name.toLocaleLowerCase()));
  let name = parsed.name,
    suffix = 2;
  while (taken.has(name.toLocaleLowerCase()))
    name = `${parsed.name} (${suffix++})`;
  const preset = {
    id: newId(),
    name,
    values: parsed.values,
  };
  return {
    name,
    settings: {
      ...settings,
      preset: "Custom",
      custom: preset.values,
      saved: [...saved, preset],
      selected: preset.id,
    },
  };
}

/** Random slider steps for the shown parameters, as the fork's Randomize. */
export function randomize(
  settings: AnimatorSettings,
  ids: AnimatorParameterId[],
  random = Math.random,
): AnimatorSettings {
  const rolls = Float64Array.from(ids, () => random());
  const next = JSON.parse(
    engine.randomizeAnimatorValues(
      settings.custom ? JSON.stringify(settings.custom) : "null",
      ids,
      rolls,
    ),
  ) as AnimatorValues;
  return { ...settings, preset: "Custom", custom: next, selected: null };
}

/** Parameters shown at a detail level. */
export const visibleParameters = (detail: AnimatorDetail = "Basic") =>
  ANIMATOR_PARAMETERS.filter(
    (item) =>
      ANIMATOR_DETAILS.indexOf(item.level) <=
      Math.max(0, ANIMATOR_DETAILS.indexOf(detail)),
  );
