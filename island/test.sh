#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

echo "==> 1. Running Swift unit tests (geometry, hotkeys, dual-engine)..."
TMP_BIN="$(mktemp -t orca-island-tests)"
trap 'rm -f "$TMP_BIN"' EXIT
swiftc \
  -warnings-as-errors \
  -framework AppKit \
  -framework AVFoundation \
  -framework Carbon \
  -framework CoreGraphics \
  -framework Foundation \
  swift/Geometry.swift \
  swift/IslandPanel.swift \
  swift/HotKeyManager.swift \
  swift/DataCollector.swift \
  tests/IslandTests.swift \
  -o "$TMP_BIN"
"$TMP_BIN"

echo "==> 2. Verifying CESP openpeon.json manifests & offline audio integrity (silent ffprobe/volumedetect)..."
MISSING_AUDIO=0
for pack in sanguo warcraft zen; do
  for clip in task_working input_required task_complete task_error; do
    if [[ ! -s "$ROOT_DIR/packs/$pack/${clip}.m4a" ]]; then
      MISSING_AUDIO=1
    fi
  done
done
if [[ "$MISSING_AUDIO" -eq 1 ]]; then
  echo "  -> Missing local .m4a clips detected; running offline generator..."
  python3 "$ROOT_DIR/scripts/generate_audio_packs.py"
fi
python3 - "$ROOT_DIR/packs" <<'PY'
import json, subprocess, sys
from pathlib import Path

root = Path(sys.argv[1])
required_packs = ["sanguo", "warcraft", "zen"]
required_cats = ["task.working", "input.required", "task.complete", "task.error"]

for pack in required_packs:
    m_path = root / pack / "openpeon.json"
    assert m_path.is_file(), f"Missing manifest: {m_path}"
    m = json.loads(m_path.read_text(encoding="utf-8"))
    assert m.get("name") == pack, f"Pack name mismatch: {m.get('name')} != {pack}"
    cats = m.get("categories", {})
    for cat in required_cats:
        sounds = cats.get(cat, {}).get("sounds", [])
        assert len(sounds) >= 1, f"Missing sounds in {pack}/{cat}"
        f = root / pack / sounds[0]["file"]
        assert f.is_file() and f.stat().st_size > 2000, f"Invalid audio file: {f}"
        probe = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_name,channels",
            "-of", "json", str(f)
        ]))
        dur = float(probe["format"]["duration"])
        assert 0.5 <= dur <= 8.0, f"Unexpected duration {dur}s for {f}"
        vol_out = subprocess.run(
            ["ffmpeg", "-hide_banner", "-i", str(f), "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True, text=True, check=True
        ).stderr
        mean_db = None
        max_db = None
        for line in vol_out.splitlines():
            if "mean_volume:" in line:
                mean_db = float(line.split("mean_volume:")[1].split("dB")[0].strip())
            if "max_volume:" in line:
                max_db = float(line.split("max_volume:")[1].split("dB")[0].strip())
        assert mean_db is not None and -35.0 <= mean_db <= -8.0, f"Bad mean_volume {mean_db} dB for {f}"
        assert max_db is not None and -12.0 <= max_db <= -0.1, f"Bad max_volume {max_db} dB for {f}"
    print(f"  ✔ CESP pack '{pack}' verified (4/4 clips valid, non-silent, non-clipping)")
PY

echo "==> 3. Building & strict codesign verification..."
./build.sh
test -x "$ROOT_DIR/dist/Orca灵动岛.app/Contents/MacOS/OrcaIslandCopilot"
test -f "$ROOT_DIR/dist/Orca灵动岛.app/Contents/Resources/web/index.html"
test -f "$ROOT_DIR/dist/Orca灵动岛.app/Contents/Resources/packs/sanguo/openpeon.json"
test -f "$ROOT_DIR/dist/Orca灵动岛.app/Contents/Resources/packs/warcraft/openpeon.json"
test -f "$ROOT_DIR/dist/Orca灵动岛.app/Contents/Resources/packs/zen/openpeon.json"
for pack in sanguo warcraft zen; do
  for clip in task_working input_required task_complete task_error; do
    test -s "$ROOT_DIR/dist/Orca灵动岛.app/Contents/Resources/packs/$pack/${clip}.m4a"
  done
done
/usr/bin/codesign --verify --deep --strict "$ROOT_DIR/dist/Orca灵动岛.app"

echo "==> All native checks, CESP audio checks, and build verification PASSED."
