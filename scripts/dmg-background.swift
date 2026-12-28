// Draws the macOS DMG window background: "DOUBLE-CLICK" with an arrow curving
// to the installer icon at (180, 185), matching "dmg" in package.json.
// Coordinates below are from the top-left.
//   swift scripts/dmg-background.swift build/dmg-background.png 1
//   swift scripts/dmg-background.swift build/dmg-background@2x.png 2
import AppKit

let args = CommandLine.arguments
let out = args[1], scale = CGFloat(Double(args[2])!)
let w: CGFloat = 540, h: CGFloat = 380
let dy: CGFloat = 25  // vertical offset of the whole group
func pt(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: h - y - dy) }
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w*scale), pixelsHigh: Int(h*scale), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
rep.size = NSSize(width: w, height: h)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor(calibratedWhite: 0.96, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: w, height: h).fill()
let ink = NSColor(calibratedWhite: 0.2, alpha: 1)

let p = NSMutableParagraphStyle(); p.alignment = .center
let text = NSAttributedString(string: "DOUBLE-CLICK", attributes: [.font: NSFont.systemFont(ofSize: 28, weight: .heavy), .foregroundColor: ink, .paragraphStyle: p])
text.draw(in: NSRect(x: 290, y: h - 132 - dy, width: 240, height: 38))

// Curve from under the text down and left to the icon's right edge.
let start = pt(400, 140), end = pt(252, 165)
let curve = NSBezierPath()
curve.move(to: start)
curve.curve(to: end, controlPoint1: pt(395, 200), controlPoint2: pt(310, 200))
curve.lineWidth = 2.5; curve.lineCapStyle = .round
ink.setStroke(); curve.stroke()
// Arrowhead along the last tangent (controlPoint2 -> end).
let c2 = pt(310, 200)
let angle = atan2(end.y - c2.y, end.x - c2.x)
let len: CGFloat = 13, spread: CGFloat = 0.5
let head = NSBezierPath()
head.move(to: NSPoint(x: end.x - len * cos(angle - spread), y: end.y - len * sin(angle - spread)))
head.line(to: end)
head.line(to: NSPoint(x: end.x - len * cos(angle + spread), y: end.y - len * sin(angle + spread)))
head.lineWidth = 2.5; head.lineCapStyle = .round; head.lineJoinStyle = .round
head.stroke()
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
