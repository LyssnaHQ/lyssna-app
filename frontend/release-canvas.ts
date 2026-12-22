/** Frees a closed canvas's WebGL context at once. Browsers allow only so many
 *  and otherwise hold each until garbage collection. A canvas still on the
 *  page is about to be drawn on again, so it is left alone. */
export function releaseCanvas(canvas: HTMLCanvasElement) {
  setTimeout(() => {
    if (canvas.isConnected) return;
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  });
}
