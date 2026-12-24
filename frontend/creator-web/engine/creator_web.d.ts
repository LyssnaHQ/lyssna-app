/* tslint:disable */
/* eslint-disable */

export function audio_duration(id: number): number;

export function clip(id: number, from_ms: number, to_ms: number): Float32Array;

/**
 * Keeps 44.1 kHz interleaved stereo for the calls below.
 */
export function load_audio(stereo: Float32Array): number;

/**
 * Each onset's time and strength one after the other, then the audio length read.
 */
export function onsets(id: number): Float64Array;

/**
 * Same rules as the desktop's `parse_lyric_file`; returns the lyrics as JSON.
 */
export function parse_lyric_file(filename: string, contents: string, duration_ms: number): string;

export function peaks(id: number, buckets: number): Uint8Array;

export function release_audio(id: number): void;

export function spectrogram(id: number, from_ms: number, to_ms: number, columns: number, rows: number, log_pitch: boolean, log_volume: boolean, voice?: boolean | null): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly audio_duration: (a: number) => [number, number, number];
    readonly clip: (a: number, b: number, c: number) => [number, number, number, number];
    readonly load_audio: (a: number, b: number) => [number, number, number];
    readonly onsets: (a: number) => [number, number, number, number];
    readonly parse_lyric_file: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly peaks: (a: number, b: number) => [number, number, number, number];
    readonly release_audio: (a: number) => void;
    readonly spectrogram: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
