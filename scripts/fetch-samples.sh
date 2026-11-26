#!/usr/bin/env bash
# Downloads the CC-BY sample media used by the demo project (≈ 58 MB) from the
# Blender Foundation open-movie archive mirrored on Hugging Face.
set -euo pipefail
cd "$(dirname "$0")/../samples/media"
BASE="https://huggingface.co/datasets/LittleNyima/blender-open-movies-media/resolve/main"
fetch() { [ -s "$2" ] && { echo "✓ $2"; return; }; echo "↓ $2"; curl -fL --retry 3 -o "$2.part" "$BASE/$1" && mv "$2.part" "$2"; }
fetch "tears-of-steel/files/Video%20Extras/47_tos_casting-720p.mp4" tears-of-steel-casting.mp4
fetch "big-buck-bunny/files/Videos%20%26%20Making%20of/271_trailer_1080p-1080p.mp4" big-buck-bunny-trailer.mp4
fetch "tears-of-steel/files/Tutorials/54_fracturing_dynamics-720p.mp4" blender-fracturing-tutorial.mp4
echo "Samples ready in samples/media"
