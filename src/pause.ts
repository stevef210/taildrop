/**
 * Cooperative pauses for long loops on the server's main thread. On the 0.1-CPU host a loop that
 * takes 0.3 s on a desktop holds the event loop for ~10 s, longer than the platform's 5-second
 * health check. `await pause()` inside the loop hands the event loop back (setImmediate) once
 * `sliceMs` of wall time has passed since the last hand-back, and is a no-op otherwise.
 */
export function pauser(sliceMs = 15): () => Promise<void> | void {
  let last = performance.now();
  return () => {
    if (performance.now() - last < sliceMs) return;
    return new Promise<void>((res) => setImmediate(() => { last = performance.now(); res(); }));
  };
}
