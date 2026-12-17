// Measurement oracle for the macOS docking pass (ruling S10, MD22). Test tooling, never shipped:
// `axwid` uses the private _AXUIElementGetWindow only as ground truth to grade the product's public
// pid+bounds match (MD8). Build on the Mac: swiftc -O oracle.swift -o oracle
// Modes:
//   poll <hostWid> <progWid>   every 1 ms: on change print "epochMs covered hx hy hw hh px py pw ph"
//                              (covered=1 when host is above program in the on-screen order;
//                              an off-screen program prints 0 0 0 0, which measure-kit reads as hidden)
//   top <x> <y>                "pid wid owner" of the first visible window under a global point
//   cpu <pid> <ms>             every <ms>: "epochMs cpuPercentOfOneCore" from task info
//   axwid <pid>                per AX window: "title<TAB>wid" via the private symbol (oracle only)
//   state <skipWid>...         MD7: every on-screen window but the skipped ones, front to back,
//                              as "wid layer pid x y w h"
//   owner <appName|pid>        "pid wid x y w h" of each layer-0 on-screen window of that app
//                              (a number is read as a pid)
// Caveat: "covered" and bounds are window-server state, not pixels (no Screen Recording grant);
// a 1 ms poll misses a covered flip shorter than one poll plus the list call, so covered times
// and misses are lower bounds. `state` omits windows that are off screen (minimised, other Space).
import AppKit
import ApplicationServices
import Darwin

@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ el: AXUIElement, _ wid: UnsafeMutablePointer<CGWindowID>) -> AXError

func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
func onScreen() -> [[String: Any]] {
  (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
}
func bounds(_ w: [String: Any]) -> CGRect {
  (w[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero
}
setvbuf(stdout, nil, _IOLBF, 0)
let a = CommandLine.arguments

switch a[1] {
case "poll":
  let h = CGWindowID(a[2])!, p = CGWindowID(a[3])!
  var last = ""
  signal(SIGTERM) { _ in exit(0) }
  while true {
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    var hi = -1, pi = -1, hb = CGRect.zero, pb = CGRect.zero
    for (i, w) in list.enumerated() {
      guard let n = w[kCGWindowNumber as String] as? Int, n == Int(h) || n == Int(p) else { continue }
      let r = (w[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero
      if n == Int(h) { hi = i; hb = r } else { pi = i; pb = r }
    }
    let covered = (hi >= 0 && pi >= 0 && hi < pi) ? 1 : 0
    let s = "\(covered) \(Int(hb.minX)) \(Int(hb.minY)) \(Int(hb.width)) \(Int(hb.height)) \(Int(pb.minX)) \(Int(pb.minY)) \(Int(pb.width)) \(Int(pb.height))"
    if s != last { print(String(format: "%.2f ", nowMs()) + s); last = s }
    usleep(1000)
  }
case "top":
  let pt = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
  let screenW = NSScreen.screens.first?.frame.width ?? 0
  for w in list {
    guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b),
          r.contains(pt), ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0 else { continue }
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    if owner == "Window Server" || (owner == "Dock" && r.width >= screenW) { continue }
    print("\(w[kCGWindowOwnerPID as String] as? Int ?? 0) \(w[kCGWindowNumber as String] as? Int ?? 0) \(owner)")
    exit(0)
  }
  print("0 0 none")
case "cpu":
  let pid = Int32(a[2])!, every = UInt32(a[3])!
  var tb = mach_timebase_info_data_t(); mach_timebase_info(&tb)
  func ticks() -> Double? {
    var ti = proc_taskinfo()
    let n = proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &ti, Int32(MemoryLayout<proc_taskinfo>.size))
    guard n == Int32(MemoryLayout<proc_taskinfo>.size) else { return nil }
    return Double(ti.pti_total_user + ti.pti_total_system) * Double(tb.numer) / Double(tb.denom)
  }
  signal(SIGTERM) { _ in exit(0) }
  var lastT = nowMs(), lastC = ticks() ?? 0
  while true {
    usleep(every * 1000)
    guard let c = ticks() else { exit(0) }
    let t = nowMs()
    print(String(format: "%.2f %.2f", t, (c - lastC) / 1e6 / (t - lastT) * 100))
    lastT = t; lastC = c
  }
case "axwid":
  let app = AXUIElementCreateApplication(Int32(a[2])!)
  var v: CFTypeRef?
  AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &v)
  for w in (v as? [AXUIElement]) ?? [] {
    var t: CFTypeRef?; AXUIElementCopyAttributeValue(w, kAXTitleAttribute as CFString, &t)
    var wid: CGWindowID = 0; _ = _AXUIElementGetWindow(w, &wid)
    print("\((t as? String) ?? "")\t\(wid)")
  }
case "state":
  let skip = Set(a.dropFirst(2).compactMap { Int($0) })
  for w in onScreen() {
    let n = w[kCGWindowNumber as String] as? Int ?? 0
    if skip.contains(n) { continue }
    let r = bounds(w)
    print("\(n) \(w[kCGWindowLayer as String] as? Int ?? 0) \(w[kCGWindowOwnerPID as String] as? Int ?? 0) \(Int(r.minX)) \(Int(r.minY)) \(Int(r.width)) \(Int(r.height))")
  }
case "owner":
  let byPid = Int(a[2])
  for w in onScreen() where (w[kCGWindowLayer as String] as? Int) == 0
    && (byPid.map { (w[kCGWindowOwnerPID as String] as? Int) == $0 } ?? ((w[kCGWindowOwnerName as String] as? String) == a[2])) {
    let r = bounds(w)
    print("\(w[kCGWindowOwnerPID as String] as? Int ?? 0) \(w[kCGWindowNumber as String] as? Int ?? 0) \(Int(r.minX)) \(Int(r.minY)) \(Int(r.width)) \(Int(r.height))")
  }
default:
  print("unknown mode"); exit(2)
}
