#!/usr/bin/env bash
set -euo pipefail

# Optimize, commit, and push the curated 14-shot README gallery.
# Usage:
#   ./scripts/update-screenshots.sh             # optimize PNG->WebP, git commit & git push
#   ./scripts/update-screenshots.sh --no-push   # optimize & git commit only (skip push)
#   ./scripts/update-screenshots.sh --no-commit # optimize PNG->WebP only

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SHOT_DIR="$ROOT_DIR/docs/screenshots"

DO_COMMIT=1
DO_PUSH=1
for arg in "$@"; do
  case "$arg" in
    --no-commit) DO_COMMIT=0; DO_PUSH=0 ;;
    --no-push) DO_PUSH=0 ;;
    --push) DO_PUSH=1 ;;
    -h|--help)
      cat <<'EOF'
Usage: ./scripts/update-screenshots.sh [OPTIONS]

Optimizes the curated 14-shot README gallery in docs/screenshots/
(converts PNG -> WebP, max 1600px, quality 88, removes raw PNGs),
stages only those curated files, commits, and pushes by default.

Options:
  --no-push     Optimize and commit locally without running git push
  --no-commit   Optimize PNG -> WebP only (skip git commit and push)
  -h, --help    Show this help message and exit
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

CURATED_SHOTS=(
  shot-01-spiral-10k-hubble
  shot-02-elliptical-nucleus
  shot-03-irregular-starburst
  shot-04-spiral-small-early
  shot-05-spiral-midgame-war
  shot-06-spiral-lategame-huge
  shot-07-empire-lens
  shot-08-tactical-closeup
  shot-09-theme-tactical
  shot-10-theme-atlas
  shot-11-theme-glass
  shot-12-orrery-3d-overview
  shot-13-orrery-3d-orbit
  shot-14-planet-3d-globe
)

python3 - "$SHOT_DIR" "${CURATED_SHOTS[@]}" <<'PY'
import os
import sys
from PIL import Image

shot_dir = sys.argv[1]
shots = sys.argv[2:]
MAX_WIDTH = 1600
QUALITY = 88

converted = 0
missing = []
total_before = 0
total_after = 0

for base in shots:
    png_path = os.path.join(shot_dir, f"{base}.png")
    webp_path = os.path.join(shot_dir, f"{base}.webp")
    if os.path.isfile(png_path):
        before = os.path.getsize(png_path)
        with Image.open(png_path) as im:
            im = im.convert("RGB")
            if im.width > MAX_WIDTH:
                new_h = max(1, round(im.height * (MAX_WIDTH / im.width)))
                im = im.resize((MAX_WIDTH, new_h), Image.Resampling.LANCZOS)
            im.save(webp_path, "WEBP", quality=QUALITY, method=6)
        after = os.path.getsize(webp_path)
        os.remove(png_path)
        total_before += before
        total_after += after
        converted += 1
        print(f"  ✓ {base}.webp  ({before/1024:.0f} KB -> {after/1024:.0f} KB)")
    elif not os.path.isfile(webp_path):
        missing.append(base)

if converted:
    ratio = total_before / max(1, total_after)
    print(
        f"\nOptimized {converted} screenshot(s): "
        f"{total_before/(1024*1024):.2f} MB -> {total_after/(1024*1024):.2f} MB ({ratio:.1f}x smaller)"
    )
else:
    print("No new PNG files to convert in docs/screenshots/.")

if missing:
    print(f"Warning: missing curated shots: {', '.join(missing)}", file=sys.stderr)
PY

if [[ "$DO_COMMIT" -eq 0 ]]; then
  exit 0
fi

cd "$ROOT_DIR"

# Stage only the curated gallery files (never unrelated WIP changes)
STAGE_PATHS=()
for base in "${CURATED_SHOTS[@]}"; do
  [[ -e "docs/screenshots/${base}.webp" ]] && STAGE_PATHS+=("docs/screenshots/${base}.webp")
  if git ls-files --error-unmatch "docs/screenshots/${base}.png" >/dev/null 2>&1; then
    STAGE_PATHS+=("docs/screenshots/${base}.png")
  fi
done

if [[ "${#STAGE_PATHS[@]}" -eq 0 ]]; then
  echo "Nothing to stage."
  exit 0
fi

git add -A -- "${STAGE_PATHS[@]}"

if git diff --cached --quiet; then
  echo "No screenshot changes to commit."
  exit 0
fi

STAMP="$(date -u +'%Y-%m-%d %H:%M UTC')"
git commit -m "docs: update README gallery screenshots ($STAMP)"

if [[ "$DO_PUSH" -eq 1 ]]; then
  git push
fi
