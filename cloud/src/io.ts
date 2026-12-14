export async function writeObject(
  bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array> | null, size: number, signal: AbortSignal,
) {
  if (!body) {
    if (size !== 0) throw new Error("Missing upload body");
    return bucket.put(key, new Uint8Array());
  }
  const stream = new FixedLengthStream(size);
  const [stored] = await Promise.all([
    bucket.put(key, stream.readable, { httpMetadata: { contentType: "application/octet-stream" } }),
    body.pipeTo(stream.writable, { signal }),
  ]);
  return stored;
}

export async function publishInput(
  remove: () => Promise<void>, commit: () => Promise<boolean>,
): Promise<boolean> {
  // An RPC failure can follow a successful commit. Keep the object for the cleanup alarm
  // unless the store explicitly rejects ownership.
  if (await commit()) return true;
  await remove();
  return false;
}
