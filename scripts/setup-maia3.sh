#!/usr/bin/env bash
# Set up Maia 3: Python venv, CPU PyTorch, the maia3 package, and checkpoints.
# Everything lands in engines/, which is gitignored and reproducible.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENG="$ROOT/engines"
VENV="$ENG/maia3-venv"
PY="$VENV/bin/python"
HF="$ENG/maia3-hf"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing dependency: $1" >&2
    exit 1
  }
}

need node

if [ -f "$ENG/maia3.ready" ] &&
  node "$ROOT/scripts/engine-assets.mjs" maia3 &&
  "$PY" -c 'import torch, maia3' >/dev/null 2>&1; then
  echo "Maia 3 is already installed and verified."
  exit 0
fi

need git

mkdir -p "$ENG" "$HF"
revision="$(node "$ROOT/scripts/engine-assets.mjs" maia3-revision)"
source_url="git+https://github.com/CSSLab/maia3.git@$revision"
rm -f "$ENG/maia3.ready"

if [ ! -x "$PY" ]; then
  if command -v uv >/dev/null 2>&1; then
    echo "Creating Python 3.12 venv with uv..."
    uv venv --python 3.12 "$VENV"
  else
    echo "Creating Python venv..."
    python3 -m venv "$VENV"
  fi
fi

if command -v uv >/dev/null 2>&1; then
  echo "Installing CPU PyTorch..."
  uv pip install --python "$PY" --index-url https://download.pytorch.org/whl/cpu torch
  echo "Installing maia3..."
  uv pip install --python "$PY" "$source_url"
else
  "$PY" -m pip install --upgrade pip
  echo "Installing CPU PyTorch..."
  "$PY" -m pip install --index-url https://download.pytorch.org/whl/cpu torch
  echo "Installing maia3..."
  "$PY" -m pip install "$source_url"
fi

node "$ROOT/scripts/engine-assets.mjs" maia3 --install

if ! "$PY" -c 'import torch, maia3'; then
  echo "The Python environment cannot import torch and maia3." >&2
  exit 1
fi

touch "$ENG/maia3.ready"
echo "Maia 3 is ready. Pick a Maia 3 model and rating in Kibitz."
