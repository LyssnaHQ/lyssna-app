let worker: Worker | undefined;
const waiting = new Map<
  number,
  { done: (value: unknown) => void; fail: (error: Error) => void }
>();
let serial = 0;

/** The app's romanize_lyrics, run in a worker started on first use. */
export function romanizeLines(lines: unknown, options: unknown) {
  if (!worker) {
    worker = new Worker(new URL("./romanize-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }) => {
      const call = waiting.get(data.id);
      if (!call) return;
      waiting.delete(data.id);
      if ("error" in data) call.fail(new Error(data.error));
      else call.done(data.value);
    };
  }
  return new Promise((done, fail) => {
    waiting.set(++serial, { done, fail });
    worker!.postMessage({ id: serial, lines, options });
  });
}
