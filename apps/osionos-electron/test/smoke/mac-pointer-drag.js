// osascript -l JavaScript mac-pointer-drag.js x1 y1 x2 y2 — one real left-button drag in screen points. Takes the pointer for about 1.5 s.
ObjC.import("CoreGraphics");
function run(argv) {
  const [x1, y1, x2, y2] = argv.map(Number);
  const post = (type, x, y) => { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, type, { x, y }, 0)); };
  post(5, x1, y1); delay(0.15);          // moved
  post(1, x1, y1); delay(0.25);          // left down
  const steps = 24;
  for (let i = 1; i <= steps; i += 1) { post(6, x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps); delay(0.04); }
  post(6, x2, y2); delay(0.3);
  post(2, x2, y2);                        // left up
  return "dragged";
}
