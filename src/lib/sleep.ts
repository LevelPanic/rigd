/**
 * Block the current thread for `ms` — no subprocess, no busy-wait. Used by the
 * stop grace period and the registry lock's acquire backoff.
 */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
