/**
 * Work that finishes after the response, such as remembering a search. An ordinary server just
 * keeps running, but Vercel may pause the program once the response is sent, so its entry point
 * (src/vercel/app.ts) waits for backgroundDone() first. Tasks must handle their own errors.
 */
const running = new Set<Promise<unknown>>();

export function inBackground<T>(task: Promise<T>): Promise<T> {
  const done = task.finally(() => running.delete(settled));
  const settled = done.catch(() => undefined);
  running.add(settled);
  return done;
}

export async function backgroundDone(): Promise<void> {
  while (running.size) await Promise.all(running);
}
