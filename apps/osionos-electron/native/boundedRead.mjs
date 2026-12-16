// Reads a web stream, counting bytes as they arrive: past `max` the stream is cancelled and null
// comes back, so an endless or huge body is never buffered whole first.
export async function readBoundedBytes(stream, max) {
  if (!stream) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > max) { await stream.cancel().catch(() => {}); return null; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The same, as UTF-8 text.
export async function readBounded(stream, max) {
  const bytes = await readBoundedBytes(stream, max);
  return bytes === null ? null : bytes.toString("utf8");
}
