#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="$ROOT_DIR/dist"
APP_NAME="Orca灵动岛.app"
APP_DIR="$DIST_DIR/$APP_NAME"
CONTENTS_DIR="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"
WEB_DEST="$RESOURCES_DIR/web"
PACKS_DEST="$RESOURCES_DIR/packs"
BIN_PATH="$MACOS_DIR/OrcaIslandCopilot"

echo "==> Building $APP_NAME ..."

# 0. Ensure 3 offline CESP audio packs (12 .m4a clips) exist; synthesize locally offline if missing
MISSING_AUDIO=0
for pack in sanguo warcraft zen; do
  for clip in task_working input_required task_complete task_error; do
    if [[ ! -s "$ROOT_DIR/packs/$pack/${clip}.m4a" ]]; then
      MISSING_AUDIO=1
    fi
  done
done
if [[ "$MISSING_AUDIO" -eq 1 ]]; then
  echo "==> Synthesizing offline CESP audio packs locally (no network required)..."
  python3 "$ROOT_DIR/scripts/generate_audio_packs.py"
fi

rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$WEB_DEST" "$PACKS_DEST"

# 1. Compile Swift (zero errors, zero warnings)
swiftc \
  -O \
  -warnings-as-errors \
  -framework AppKit \
  -framework AVFoundation \
  -framework Carbon \
  -framework CoreGraphics \
  -framework Foundation \
  -framework WebKit \
  "$ROOT_DIR/swift/Geometry.swift" \
  "$ROOT_DIR/swift/IslandPanel.swift" \
  "$ROOT_DIR/swift/HotKeyManager.swift" \
  "$ROOT_DIR/swift/DataCollector.swift" \
  "$ROOT_DIR/swift/main.swift" \
  -o "$BIN_PATH"

# 2. Bundle Info.plist, Web UI, and offline CESP audio packs
cp "$ROOT_DIR/swift/Info.plist" "$CONTENTS_DIR/Info.plist"
cp "$ROOT_DIR/web/index.html" "$WEB_DEST/index.html"
cp "$ROOT_DIR/web/styles.css" "$WEB_DEST/styles.css"
cp "$ROOT_DIR/web/rain-audio.js" "$WEB_DEST/rain-audio.js"
cp "$ROOT_DIR/web/ui.js" "$WEB_DEST/ui.js"
cp -R "$ROOT_DIR/packs/"* "$PACKS_DEST/"
for pack in sanguo warcraft zen; do
  for clip in task_working input_required task_complete task_error; do
    test -s "$PACKS_DEST/$pack/${clip}.m4a"
  done
done

# 3. Generate native macOS AppIcon.icns (Obsidian Gold Dynamic Island Waveform)
if command -v iconutil >/dev/null 2>&1; then
  TMP_ICON_DIR="$(mktemp -d)"
  ICONSET="$TMP_ICON_DIR/AppIcon.iconset"
  mkdir -p "$ICONSET"
  swift - "$ICONSET" <<'SWIFT'
import AppKit
import Foundation

let iconsetPath = CommandLine.arguments[1]
let sizes: [(Int, String)] = [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"),
    (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"),
    (1024, "icon_512x512@2x.png")
]

func renderIcon(px: Int) -> Data {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let ctx = NSGraphicsContext.current!.cgContext

    let pad = s * 0.08
    let rect = CGRect(x: pad, y: pad, width: s - pad * 2, height: s - pad * 2)
    let bgPath = CGPath(roundedRect: rect, cornerWidth: s * 0.22, cornerHeight: s * 0.22, transform: nil)
    ctx.addPath(bgPath)
    ctx.clip()

    let colors = [
        CGColor(red: 0.06, green: 0.09, blue: 0.14, alpha: 1),
        CGColor(red: 0.03, green: 0.05, blue: 0.08, alpha: 1)
    ] as CFArray
    let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1])!
    ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: s), end: CGPoint(x: s, y: 0), options: [])

    ctx.resetClip()
    ctx.addPath(bgPath)
    ctx.setStrokeColor(CGColor(red: 0.96, green: 0.72, blue: 0.34, alpha: 0.38))
    ctx.setLineWidth(max(1.0, s * 0.02))
    ctx.strokePath()

    // Obsidian Dynamic Island capsule
    let pw = s * 0.62
    let ph = s * 0.24
    let px0 = (s - pw) / 2
    let py0 = (s - ph) / 2
    let pill = CGPath(roundedRect: CGRect(x: px0, y: py0, width: pw, height: ph), cornerWidth: ph / 2, cornerHeight: ph / 2, transform: nil)
    ctx.setFillColor(CGColor(red: 0.02, green: 0.03, blue: 0.05, alpha: 1))
    ctx.addPath(pill)
    ctx.fillPath()
    ctx.setStrokeColor(CGColor(red: 0.36, green: 0.88, blue: 0.96, alpha: 0.7))
    ctx.setLineWidth(max(1.2, s * 0.022))
    ctx.addPath(pill)
    ctx.strokePath()

    // Glowing waveform bars inside capsule
    let bars: [(CGFloat, CGFloat, Bool)] = [
        (0.32, 0.07, false),
        (0.41, 0.13, true),
        (0.50, 0.16, true),
        (0.59, 0.11, false),
        (0.68, 0.08, false)
    ]
    for (rx, rh, gold) in bars {
        let bw = max(1.5, s * 0.038)
        let bh = s * rh
        let r = CGRect(x: s * rx - bw / 2, y: s * 0.5 - bh / 2, width: bw, height: bh)
        let bp = CGPath(roundedRect: r, cornerWidth: bw / 2, cornerHeight: bw / 2, transform: nil)
        ctx.setFillColor(gold ? CGColor(red: 0.96, green: 0.72, blue: 0.34, alpha: 1) : CGColor(red: 0.36, green: 0.88, blue: 0.96, alpha: 1))
        ctx.addPath(bp)
        ctx.fillPath()
    }

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

for (px, name) in sizes {
    let data = renderIcon(px: px)
    try! data.write(to: URL(fileURLWithPath: iconsetPath).appendingPathComponent(name))
}
SWIFT
  iconutil -c icns "$ICONSET" -o "$RESOURCES_DIR/AppIcon.icns"
  rm -rf "$TMP_ICON_DIR"
fi

# 4. Ad-hoc codesign & strict verification
/usr/bin/codesign --force --deep --sign - "$APP_DIR"
/usr/bin/codesign --verify --deep --strict "$APP_DIR"

echo "==> Built & signed successfully: $APP_DIR"
ls -lh "$BIN_PATH"
