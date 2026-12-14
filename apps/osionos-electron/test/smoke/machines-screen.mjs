// The whole X screen as a PNG, native boxes included: Page.captureScreenshot draws the page only, and
// main's boxes are their own X windows. native-entry.sh starts Xvfb with -fbdir, so its framebuffer
// is a file in XWD format; this turns it into a PNG with node's own zlib.
// Caveat: only a 32-bits-per-pixel ZPixmap (Xvfb's 24-bit depth) is read; any other layout returns
// null and the caller reports no screen shot, never a wrong one.
import { existsSync, readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const FRAMEBUFFER = "/tmp/fb/Xvfb_screen0";

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

// XWD's header is 25 big-endian CARD32s, then the window name, then ncolors 12-byte colours.
export function xwdToPng(xwd) {
  const field = (index) => xwd.readUInt32BE(index * 4);
  const [headerSize, width, height, byteOrder, bitsPerPixel, bytesPerLine, ncolors] = [0, 4, 5, 7, 11, 12, 19].map(field);
  if (bitsPerPixel !== 32 || field(2) !== 2) return null;
  const start = headerSize + ncolors * 12;
  if (xwd.length < start + bytesPerLine * height) return null;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = start + y * bytesPerLine;
    const out = y * (width * 3 + 1) + 1;
    for (let x = 0; x < width; x++) {
      const at = row + x * 4;
      // byte order 0 (LSBFirst): the pixel 0x00RRGGBB is stored B, G, R, pad.
      const [r, g, b] = byteOrder === 0 ? [xwd[at + 2], xwd[at + 1], xwd[at]] : [xwd[at + 1], xwd[at + 2], xwd[at + 3]];
      raw[out + x * 3] = r;
      raw[out + x * 3 + 1] = g;
      raw[out + x * 3 + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const screenPng = () => (existsSync(FRAMEBUFFER) ? xwdToPng(readFileSync(FRAMEBUFFER)) : null);
