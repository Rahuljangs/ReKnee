// Reproducible macOS renderer for store artwork; does not launch or control any UI.
import AppKit
import ImageIO
import UniformTypeIdentifiers

let output = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "artifacts/store")
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
func color(_ hex: UInt32) -> CGColor {
    CGColor(red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
}
func leaf(_ context: CGContext, _ rect: CGRect) {
    context.saveGState()
    context.translateBy(x: rect.minX, y: rect.maxY)
    context.scaleBy(x: rect.width / 1024, y: -rect.height / 1024)
    // Exact geometry and palette from apps/mobile/assets/mark.svg.
    let shape = CGMutablePath()
    shape.move(to: CGPoint(x: 338, y: 646))
    shape.addCurve(to: CGPoint(x: 724, y: 260), control1: CGPoint(x: 214, y: 399), control2: CGPoint(x: 463, y: 286))
    shape.addCurve(to: CGPoint(x: 338, y: 646), control1: CGPoint(x: 758, y: 544), control2: CGPoint(x: 609, y: 759))
    shape.closeSubpath()
    context.setFillColor(color(0xD7E7AE)); context.addPath(shape); context.fillPath()
    let vein = CGMutablePath(); vein.move(to: CGPoint(x: 280, y: 770))
    vein.addCurve(to: CGPoint(x: 628, y: 387), control1: CGPoint(x: 360, y: 619), control2: CGPoint(x: 462, y: 495))
    context.setStrokeColor(color(0x205E51)); context.setLineWidth(32); context.setLineCap(.round)
    context.addPath(vein); context.strokePath(); context.restoreGState()
}
func text(_ value: String, x: CGFloat, y: CGFloat, size: CGFloat, serif: Bool = false, hex: UInt32 = 0xF6F7EF) {
    let font = serif ? (NSFont(name: "Georgia", size: size) ?? NSFont.systemFont(ofSize: size)) : NSFont.systemFont(ofSize: size)
    (value as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: font, .foregroundColor: NSColor(cgColor: color(hex))!])
}
func render(_ name: String, width: Int, height: Int, alpha: Bool = false, draw: (CGContext) -> Void) throws {
    let info = alpha ? CGImageAlphaInfo.premultipliedLast : CGImageAlphaInfo.noneSkipLast
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: info.rawValue) else { fatalError("Cannot create artwork context") }
    context.setFillColor(color(0x205E51)); context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    draw(context)
    NSGraphicsContext.restoreGraphicsState()
    let url = output.appendingPathComponent(name)
    guard let image = context.makeImage(), let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { fatalError("Cannot encode artwork") }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { fatalError("Cannot save artwork") }
    print("Created \(name): \(width)×\(height)")
}
try render("google-play-icon-512.png", width: 512, height: 512, alpha: true) { leaf($0, CGRect(x: 0, y: 0, width: 512, height: 512)) }
try render("app-store-icon-1024.png", width: 1024, height: 1024) { leaf($0, CGRect(x: 0, y: 0, width: 1024, height: 1024)) }
try render("google-play-feature-1024x500.png", width: 1024, height: 500) { context in
    context.setFillColor(color(0x2A6B5C)); context.fillEllipse(in: CGRect(x: 680, y: 100, width: 310, height: 310))
    context.setStrokeColor(color(0x3A7B67)); context.setLineWidth(1.5)
    context.strokeEllipse(in: CGRect(x: 650, y: 70, width: 370, height: 370))
    context.strokeEllipse(in: CGRect(x: 620, y: 40, width: 430, height: 430))
    leaf(context, CGRect(x: 620, y: 40, width: 430, height: 430))
    text("ReeKnee.", x: 64, y: 358, size: 52, serif: true)
    text("A little support.", x: 64, y: 234, size: 45, serif: true)
    text("A day at a time.", x: 64, y: 175, size: 45, serif: true)
    text("Recovery questions · routines · small wins", x: 68, y: 104, size: 20, hex: 0xD7E7AE)
}
