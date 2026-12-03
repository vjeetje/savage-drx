import Foundation
import AVFoundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let TARGET_W = 960
let TARGET_H = 540

struct RegionBox: Decodable {
    let name: String
    let x: Int
    let y: Int
    let w: Int
    let h: Int
}

func makeRGBABuffer(from cgImage: CGImage, width: Int = TARGET_W, height: Int = TARGET_H) -> [UInt8]? {
    var buf = [UInt8](repeating: 0, count: width * height * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    guard let ctx = CGContext(
        data: &buf,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: cs,
        bitmapInfo: bitmapInfo
    ) else { return nil }
    ctx.interpolationQuality = .high
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    return buf
}

func loadPNG(_ path: String) -> [UInt8]? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
    return makeRGBABuffer(from: cg, width: TARGET_W, height: TARGET_H)
}

func savePNG(_ buf: [UInt8], width: Int, height: Int, to path: String) -> Bool {
    var copy = buf
    let cs = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    guard let ctx = CGContext(
        data: &copy,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: cs,
        bitmapInfo: bitmapInfo
    ), let cg = ctx.makeImage() else { return false }
    let url = URL(fileURLWithPath: path)
    let parent = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
    guard let dst = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        return false
    }
    CGImageDestinationAddImage(dst, cg, nil)
    return CGImageDestinationFinalize(dst)
}

func extractFrameBuffer(asset: AVURLAsset, gen: AVAssetImageGenerator, timeSec: Double) -> [UInt8]? {
    let dur = CMTimeGetSeconds(asset.duration)
    let clampedT = max(0.0, min(max(0.0, dur - 0.04), timeSec))
    let cm = CMTime(seconds: clampedT, preferredTimescale: 600)
    guard let cg = try? gen.copyCGImage(at: cm, actualTime: nil) else { return nil }
    return makeRGBABuffer(from: cg, width: TARGET_W, height: TARGET_H)
}

func computeLuminance(_ buf: [UInt8]) -> [Double] {
    let n = TARGET_W * TARGET_H
    var luma = [Double](repeating: 0.0, count: n)
    for i in 0..<n {
        let o = i * 4
        luma[i] = 0.299 * Double(buf[o]) + 0.587 * Double(buf[o + 1]) + 0.114 * Double(buf[o + 2])
    }
    return luma
}

func regionMetrics(
    refBuf: [UInt8],
    outBuf: [UInt8],
    refLuma: [Double],
    outLuma: [Double],
    x0: Int,
    y0: Int,
    rw: Int,
    rh: Int
) -> (ssim: Double, mae: Double, psnr: Double) {
    let rx0 = max(0, min(TARGET_W - 1, x0))
    let ry0 = max(0, min(TARGET_H - 1, y0))
    let rx1 = max(rx0 + 1, min(TARGET_W, x0 + rw))
    let ry1 = max(ry0 + 1, min(TARGET_H, y0 + rh))

    var absSum = 0.0
    var sqSum = 0.0
    var pixCount = 0.0
    for y in ry0..<ry1 {
        let rowBase = y * TARGET_W
        for x in rx0..<rx1 {
            let o = (rowBase + x) * 4
            let dr = Double(refBuf[o]) - Double(outBuf[o])
            let dg = Double(refBuf[o + 1]) - Double(outBuf[o + 1])
            let db = Double(refBuf[o + 2]) - Double(outBuf[o + 2])
            absSum += abs(dr) + abs(dg) + abs(db)
            sqSum += dr * dr + dg * dg + db * db
            pixCount += 3.0
        }
    }
    let mae = pixCount > 0 ? absSum / pixCount : 0.0
    let mse = pixCount > 0 ? sqSum / pixCount : 0.0
    let psnr = mse <= 1e-9 ? 99.0 : 10.0 * log10((255.0 * 255.0) / mse)

    // Windowed SSIM (8x8 blocks, stride 4)
    let c1 = (0.01 * 255.0) * (0.01 * 255.0)
    let c2 = (0.03 * 255.0) * (0.03 * 255.0)
    let win = 8
    let stride = 4
    var ssimSum = 0.0
    var winCount = 0.0
    var by = ry0
    while by + win <= ry1 {
        var bx = rx0
        while bx + win <= rx1 {
            var m1 = 0.0
            var m2 = 0.0
            for dy in 0..<win {
                let row = (by + dy) * TARGET_W + bx
                for dx in 0..<win {
                    m1 += refLuma[row + dx]
                    m2 += outLuma[row + dx]
                }
            }
            let invN = 1.0 / Double(win * win)
            m1 *= invN
            m2 *= invN
            var v1 = 0.0
            var v2 = 0.0
            var cov = 0.0
            for dy in 0..<win {
                let row = (by + dy) * TARGET_W + bx
                for dx in 0..<win {
                    let a = refLuma[row + dx] - m1
                    let b = outLuma[row + dx] - m2
                    v1 += a * a
                    v2 += b * b
                    cov += a * b
                }
            }
            v1 *= invN
            v2 *= invN
            cov *= invN
            let num = (2.0 * m1 * m2 + c1) * (2.0 * cov + c2)
            let den = (m1 * m1 + m2 * m2 + c1) * (v1 + v2 + c2)
            ssimSum += den > 1e-9 ? (num / den) : 1.0
            winCount += 1.0
            bx += stride
        }
        by += stride
    }
    let ssim = winCount > 0 ? ssimSum / winCount : 1.0
    return (ssim, mae, psnr)
}

func pearsonCorr(_ a: [Double], _ b: [Double]) -> Double {
    let n = min(a.count, b.count)
    if n == 0 { return 0.0 }
    var ma = 0.0
    var mb = 0.0
    for i in 0..<n { ma += a[i]; mb += b[i] }
    ma /= Double(n)
    mb /= Double(n)
    var num = 0.0
    var da = 0.0
    var db = 0.0
    for i in 0..<n {
        let xa = a[i] - ma
        let xb = b[i] - mb
        num += xa * xb
        da += xa * xa
        db += xb * xb
    }
    let den = sqrt(da * db)
    return den > 1e-9 ? num / den : 0.0
}

func colorHistCorr(_ refBuf: [UInt8], _ outBuf: [UInt8]) -> Double {
    let bins = 32
    var h1 = [Double](repeating: 0.0, count: bins * 3)
    var h2 = [Double](repeating: 0.0, count: bins * 3)
    let n = TARGET_W * TARGET_H
    for i in 0..<n {
        let o = i * 4
        h1[Int(refBuf[o]) >> 3] += 1.0
        h1[bins + (Int(refBuf[o + 1]) >> 3)] += 1.0
        h1[2 * bins + (Int(refBuf[o + 2]) >> 3)] += 1.0
        h2[Int(outBuf[o]) >> 3] += 1.0
        h2[bins + (Int(outBuf[o + 1]) >> 3)] += 1.0
        h2[2 * bins + (Int(outBuf[o + 2]) >> 3)] += 1.0
    }
    return pearsonCorr(h1, h2)
}

func edgeCorr(_ refLuma: [Double], _ outLuma: [Double]) -> Double {
    // Subsampled 2x Sobel gradient magnitude correlation
    var g1: [Double] = []
    var g2: [Double] = []
    g1.reserveCapacity((TARGET_W / 2) * (TARGET_H / 2))
    g2.reserveCapacity((TARGET_W / 2) * (TARGET_H / 2))
    var y = 1
    while y < TARGET_H - 1 {
        let r0 = (y - 1) * TARGET_W
        let r1 = y * TARGET_W
        let r2 = (y + 1) * TARGET_W
        var x = 1
        while x < TARGET_W - 1 {
            let gx1 = -refLuma[r0 + x - 1] + refLuma[r0 + x + 1] - 2.0 * refLuma[r1 + x - 1] + 2.0 * refLuma[r1 + x + 1] - refLuma[r2 + x - 1] + refLuma[r2 + x + 1]
            let gy1 = -refLuma[r0 + x - 1] - 2.0 * refLuma[r0 + x] - refLuma[r0 + x + 1] + refLuma[r2 + x - 1] + 2.0 * refLuma[r2 + x] + refLuma[r2 + x + 1]
            let gx2 = -outLuma[r0 + x - 1] + outLuma[r0 + x + 1] - 2.0 * outLuma[r1 + x - 1] + 2.0 * outLuma[r1 + x + 1] - outLuma[r2 + x - 1] + outLuma[r2 + x + 1]
            let gy2 = -outLuma[r0 + x - 1] - 2.0 * outLuma[r0 + x] - outLuma[r0 + x + 1] + outLuma[r2 + x - 1] + 2.0 * outLuma[r2 + x] + outLuma[r2 + x + 1]
            g1.append(sqrt(gx1 * gx1 + gy1 * gy1))
            g2.append(sqrt(gx2 * gx2 + gy2 * gy2))
            x += 2
        }
        y += 2
    }
    return pearsonCorr(g1, g2)
}

func heatmapColor(_ t: Double) -> (UInt8, UInt8, UInt8) {
    let v = max(0.0, min(1.0, t))
    // Black -> Indigo -> Red -> Orange -> Yellow -> White
    if v < 0.25 {
        let k = v / 0.25
        return (UInt8(k * 90), UInt8(k * 15), UInt8(k * 165))
    } else if v < 0.55 {
        let k = (v - 0.25) / 0.30
        return (UInt8(90 + k * 155), UInt8(15 + k * 35), UInt8(165 * (1.0 - k)))
    } else if v < 0.85 {
        let k = (v - 0.55) / 0.30
        return (UInt8(245 + k * 10), UInt8(50 + k * 185), UInt8(k * 35))
    } else {
        let k = (v - 0.85) / 0.15
        return (255, UInt8(235 + k * 20), UInt8(35 + k * 220))
    }
}

func write3PanelDiff(refBuf: [UInt8], outBuf: [UInt8], to path: String) -> Bool {
    let pw = TARGET_W * 3
    let ph = TARGET_H
    var panel = [UInt8](repeating: 255, count: pw * ph * 4)
    for y in 0..<ph {
        for x in 0..<TARGET_W {
            let so = (y * TARGET_W + x) * 4
            // Panel 0: Reference
            let d0 = (y * pw + x) * 4
            panel[d0] = refBuf[so]
            panel[d0 + 1] = refBuf[so + 1]
            panel[d0 + 2] = refBuf[so + 2]
            panel[d0 + 3] = 255
            // Panel 1: Candidate
            let d1 = (y * pw + TARGET_W + x) * 4
            panel[d1] = outBuf[so]
            panel[d1 + 1] = outBuf[so + 1]
            panel[d1 + 2] = outBuf[so + 2]
            panel[d1 + 3] = 255
            // Panel 2: Amplified abs diff heatmap (3.0x)
            let dr = abs(Int(refBuf[so]) - Int(outBuf[so]))
            let dg = abs(Int(refBuf[so + 1]) - Int(outBuf[so + 1]))
            let db = abs(Int(refBuf[so + 2]) - Int(outBuf[so + 2]))
            let amp = min(1.0, (Double(dr + dg + db) / 765.0) * 3.0)
            let (hr, hg, hb) = heatmapColor(amp)
            let d2 = (y * pw + TARGET_W * 2 + x) * 4
            panel[d2] = hr
            panel[d2 + 1] = hg
            panel[d2 + 2] = hb
            panel[d2 + 3] = 255
        }
        // Subtle 2px white divider lines
        for sepX in [TARGET_W - 1, TARGET_W, TARGET_W * 2 - 1, TARGET_W * 2] {
            let ds = (y * pw + sepX) * 4
            panel[ds] = 230; panel[ds + 1] = 230; panel[ds + 2] = 230; panel[ds + 3] = 255
        }
    }
    return savePNG(panel, width: pw, height: ph, to: path)
}

func printJSON(_ obj: Any) {
    if let d = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let s = String(data: d, encoding: .utf8) {
        print(s)
    }
}

func r4(_ v: Double) -> Double { (v * 10000.0).rounded() / 10000.0 }

let args = CommandLine.arguments
if args.count < 2 {
    fputs("Usage: visual_metrics <extract|compare|best_offset> ...\n", stderr)
    exit(2)
}

switch args[1] {
case "extract":
    guard args.count >= 5, let tSec = Double(args[4]) else { exit(2) }
    let mp4Path = args[2]
    let outPng = args[3]
    let asset = AVURLAsset(url: URL(fileURLWithPath: mp4Path))
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.requestedTimeToleranceBefore = .zero
    gen.requestedTimeToleranceAfter = .zero
    guard let buf = extractFrameBuffer(asset: asset, gen: gen, timeSec: tSec),
          savePNG(buf, width: TARGET_W, height: TARGET_H, to: outPng) else {
        fputs("Failed to extract frame at \(tSec)s from \(mp4Path)\n", stderr)
        exit(1)
    }
    printJSON(["ok": true, "timeSec": tSec, "path": outPng, "width": TARGET_W, "height": TARGET_H])

case "compare":
    guard args.count >= 5 else { exit(2) }
    let refPath = args[2]
    let outPath = args[3]
    let diffPath = args[4]
    let regionsJson = args.count >= 6 ? args[5] : "[]"
    guard let refBuf = loadPNG(refPath), let outBuf = loadPNG(outPath) else {
        fputs("Failed to load PNGs\n", stderr)
        exit(1)
    }
    let refLuma = computeLuminance(refBuf)
    let outLuma = computeLuminance(outBuf)
    let full = regionMetrics(refBuf: refBuf, outBuf: outBuf, refLuma: refLuma, outLuma: outLuma, x0: 0, y0: 0, rw: TARGET_W, rh: TARGET_H)
    let histC = colorHistCorr(refBuf, outBuf)
    let edgeC = edgeCorr(refLuma, outLuma)

    var regOut: [String: [String: Double]] = [:]
    if let rData = regionsJson.data(using: .utf8),
       let boxes = try? JSONDecoder().decode([RegionBox].self, from: rData) {
        for b in boxes {
            let rm = regionMetrics(refBuf: refBuf, outBuf: outBuf, refLuma: refLuma, outLuma: outLuma, x0: b.x, y0: b.y, rw: b.w, rh: b.h)
            regOut[b.name] = ["ssim": r4(rm.ssim), "mae_rgb": r4(rm.mae), "psnr": r4(rm.psnr)]
        }
    }
    if !diffPath.isEmpty && diffPath != "-" {
        _ = write3PanelDiff(refBuf: refBuf, outBuf: outBuf, to: diffPath)
    }
    printJSON([
        "ok": true,
        "full": [
            "ssim": r4(full.ssim),
            "mae_rgb": r4(full.mae),
            "psnr": r4(full.psnr),
            "color_hist_corr": r4(histC),
            "edge_corr": r4(edgeC),
        ],
        "regions": regOut,
        "diffPath": diffPath,
    ])

case "best_offset":
    guard args.count >= 7,
          let center = Double(args[4]),
          let halfWin = Double(args[5]),
          let step = Double(args[6]) else { exit(2) }
    let mp4Path = args[2]
    let candPath = args[3]
    let outBestPng = args.count >= 8 ? args[7] : ""
    guard let outBuf = loadPNG(candPath) else { exit(1) }
    let outLuma = computeLuminance(outBuf)
    let asset = AVURLAsset(url: URL(fileURLWithPath: mp4Path))
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
    gen.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)

    var bestT = center
    var bestScore = -999.0
    var bestSsim = 0.0
    var bestEdge = 0.0
    var bestBuf: [UInt8]? = nil

    var t = max(0.0, center - halfWin)
    let endT = center + halfWin + 1e-6
    while t <= endT {
        if let rb = extractFrameBuffer(asset: asset, gen: gen, timeSec: t) {
            let rl = computeLuminance(rb)
            // Focus alignment on 3D viewport (excluding HUD overlays)
            let m = regionMetrics(refBuf: rb, outBuf: outBuf, refLuma: rl, outLuma: outLuma, x0: 120, y0: 60, rw: 720, rh: 360)
            let ec = edgeCorr(rl, outLuma)
            let score = 0.55 * m.ssim + 0.45 * ec
            if score > bestScore {
                bestScore = score
                bestT = t
                bestSsim = m.ssim
                bestEdge = ec
                bestBuf = rb
            }
        }
        t += step
    }
    if !outBestPng.isEmpty, let bb = bestBuf {
        _ = savePNG(bb, width: TARGET_W, height: TARGET_H, to: outBestPng)
    }
    printJSON([
        "ok": true,
        "bestTimeSec": (bestT * 1000.0).rounded() / 1000.0,
        "offsetSec": ((bestT - center) * 1000.0).rounded() / 1000.0,
        "score": r4(bestScore),
        "ssim": r4(bestSsim),
        "edge_corr": r4(bestEdge),
    ])

case "batch_extract":
    guard args.count >= 3 else { exit(2) }
    struct ExtractJob: Decodable { let mp4: String; let out: String; let t: Double }
    guard let jData = try? Data(contentsOf: URL(fileURLWithPath: args[2])),
          let jobs = try? JSONDecoder().decode([ExtractJob].self, from: jData) else { exit(1) }
    var resArr: [[String: Any]] = []
    var genCache: [String: (AVURLAsset, AVAssetImageGenerator)] = [:]
    for job in jobs {
        let pair: (AVURLAsset, AVAssetImageGenerator)
        if let cached = genCache[job.mp4] {
            pair = cached
        } else {
            let asset = AVURLAsset(url: URL(fileURLWithPath: job.mp4))
            let gen = AVAssetImageGenerator(asset: asset)
            gen.appliesPreferredTrackTransform = true
            gen.requestedTimeToleranceBefore = .zero
            gen.requestedTimeToleranceAfter = .zero
            pair = (asset, gen)
            genCache[job.mp4] = pair
        }
        let ok = extractFrameBuffer(asset: pair.0, gen: pair.1, timeSec: job.t)
            .map { savePNG($0, width: TARGET_W, height: TARGET_H, to: job.out) } ?? false
        resArr.append(["out": job.out, "t": job.t, "ok": ok])
    }
    printJSON(["ok": true, "results": resArr])

case "batch_compare":
    guard args.count >= 3 else { exit(2) }
    struct CompareJob: Decodable {
        let id: String
        let ref: String
        let out: String
        let diff: String
        let regions: [RegionBox]
    }
    guard let jData = try? Data(contentsOf: URL(fileURLWithPath: args[2])),
          let jobs = try? JSONDecoder().decode([CompareJob].self, from: jData) else { exit(1) }
    var resArr: [[String: Any]] = []
    for job in jobs {
        guard let refBuf = loadPNG(job.ref), let outBuf = loadPNG(job.out) else {
            resArr.append(["id": job.id, "ok": false])
            continue
        }
        let refLuma = computeLuminance(refBuf)
        let outLuma = computeLuminance(outBuf)
        let full = regionMetrics(refBuf: refBuf, outBuf: outBuf, refLuma: refLuma, outLuma: outLuma, x0: 0, y0: 0, rw: TARGET_W, rh: TARGET_H)
        let histC = colorHistCorr(refBuf, outBuf)
        let edgeC = edgeCorr(refLuma, outLuma)
        var regOut: [String: [String: Double]] = [:]
        for b in job.regions {
            let rm = regionMetrics(refBuf: refBuf, outBuf: outBuf, refLuma: refLuma, outLuma: outLuma, x0: b.x, y0: b.y, rw: b.w, rh: b.h)
            regOut[b.name] = ["ssim": r4(rm.ssim), "mae_rgb": r4(rm.mae), "psnr": r4(rm.psnr)]
        }
        if !job.diff.isEmpty && job.diff != "-" {
            _ = write3PanelDiff(refBuf: refBuf, outBuf: outBuf, to: job.diff)
        }
        resArr.append([
            "id": job.id,
            "ok": true,
            "full": [
                "ssim": r4(full.ssim),
                "mae_rgb": r4(full.mae),
                "psnr": r4(full.psnr),
                "color_hist_corr": r4(histC),
                "edge_corr": r4(edgeC),
            ],
            "regions": regOut,
            "diffPath": job.diff,
        ])
    }
    printJSON(["ok": true, "results": resArr])

default:
    fputs("Unknown subcommand\n", stderr)
    exit(2)
}
