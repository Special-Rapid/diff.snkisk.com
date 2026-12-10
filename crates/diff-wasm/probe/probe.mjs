export async function compareFiles(
  beforeFile,
  afterFile,
  { signal, onStarted = () => {}, maxLines = 10_000_000 } = {},
) {
  signal?.throwIfAborted();
  const readStart = performance.now();
  const [before, after] = await Promise.all([
    beforeFile.arrayBuffer(),
    afterFile.arrayBuffer(),
  ]);
  signal?.throwIfAborted();
  const readMs = performance.now() - readStart;

  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    type: "module",
  });
  const start = performance.now();

  let abort;
  try {
    const result = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.status === "started") {
          try {
            onStarted();
          } catch (error) {
            reject(error);
          }
          return;
        }
        if (data.status === "verified") {
          resolve(data);
        } else {
          reject(new Error(data.message));
        }
      };
      worker.onerror = (event) => reject(new Error(event.message || "Worker failed"));
      worker.onmessageerror = () => reject(new Error("Worker result could not be read"));
      worker.postMessage({ before, after, maxLines }, [before, after]);
    });
    return { ...result, readMs, workerRoundTripMs: performance.now() - start };
  } finally {
    signal?.removeEventListener("abort", abort);
    worker.terminate();
  }
}
