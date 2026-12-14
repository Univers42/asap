// Reads a web stream as UTF-8 text, counting bytes as they arrive: past `max` the stream is
// cancelled and null comes back, so an endless or huge body is never buffered whole first.
export async function readBounded(stream, max) {
  if (!stream) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > max) { await stream.cancel().catch(() => {}); return null; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
