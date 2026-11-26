#!/usr/bin/env bash
# One-time setup: Node deps, Python worker venv, Whisper model, .env.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf "\n\033[1;33m▸ %s\033[0m\n" "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing: $1 — $2"; exit 1; }; }

need node "install Node.js 20+ (https://nodejs.org)"
need ffmpeg "install ffmpeg (macOS: brew install ffmpeg · Ubuntu: sudo apt install ffmpeg · Windows: winget install ffmpeg)"
need ffprobe "comes with ffmpeg"
PY=${PYTHON:-python3}
need "$PY" "install Python 3.10+"
node -e 'if (+process.versions.node.split(".")[0] < 20) { console.error("Node 20+ required"); process.exit(1) }'

say "Installing Node packages"
npm install --no-fund --no-audit

say "Creating Python environment (.venv) for the media worker"
[ -d .venv ] || "$PY" -m venv .venv
.venv/bin/python -m pip install --upgrade pip -q
.venv/bin/python -m pip install -r worker/requirements.txt -q

if [ ! -f .env ]; then
  say "Creating .env from .env.example"
  cp .env.example .env
fi
grep -q '^UVE_PYTHON=' .env || echo "UVE_PYTHON=$(pwd)/.venv/bin/python" >> .env

say "Downloading the Whisper speech model (≈150 MB, one time)"
MODEL=$(grep -E '^UVE_WHISPER_MODEL=' .env | cut -d= -f2); MODEL=${MODEL:-base.en}
UVE_WHISPER_MODEL="$MODEL" .venv/bin/python - <<PY
import os
from faster_whisper import WhisperModel
root = os.path.join("worker", "models", "whisper"); os.makedirs(root, exist_ok=True)
WhisperModel(os.environ.get("UVE_WHISPER_MODEL", "base.en"), device="cpu", compute_type="int8", download_root=root)
print("whisper ready")
PY

say "Self-test"
.venv/bin/python worker/uve_worker.py selftest

cat <<MSG

✓ Setup complete.
  Start the app:      npm run dev        → http://localhost:5173
  Load the demo:      npm run samples && npm run demo -- --export   (with the app running)
  Run the tests:      npm test
MSG
