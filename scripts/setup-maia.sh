#!/usr/bin/env bash
# Build lc0 locally (no root) and fetch the Maia networks.
# Everything lands in engines/, which is gitignored and reproducible.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENG="$ROOT/engines"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing dependency: $1" >&2
    exit 1
  }
}

need node
need git
need curl
need meson
need ninja
need g++
need bsdtar

if [ "$(uname -m)" != "x86_64" ]; then
  echo "This setup currently downloads the x86_64 OpenBLAS package." >&2
  exit 1
fi

mkdir -p "$ENG/maia" "$ENG/deps"

if [ ! -x "$ENG/lc0/build/release/lc0" ]; then
  node "$ROOT/scripts/engine-assets.mjs" openblas --install
  if [ ! -d "$ENG/lc0/.git" ]; then
    echo "Cloning lc0..."
    git clone --depth 1 --branch v0.32.1 \
      https://github.com/LeelaChessZero/lc0.git "$ENG/lc0"
  fi
  node "$ROOT/scripts/engine-assets.mjs" lc0
  echo "Configuring lc0..."
  if ! meson setup "$ENG/lc0/build/release" "$ENG/lc0" --buildtype=release \
    -Dopenblas_include="$ENG/deps/usr/include/openblas" \
    -Dopenblas_libdirs="$ENG/deps/usr/lib" \
    -Dispc=false -Dgtest=false -Dplain_cuda=false -Dcudnn=false \
    -Dopencl=false -Ddnnl=false -Dmkl=false -Daccelerate=false; then
    meson setup --reconfigure "$ENG/lc0/build/release" "$ENG/lc0" --buildtype=release \
      -Dopenblas_include="$ENG/deps/usr/include/openblas" \
      -Dopenblas_libdirs="$ENG/deps/usr/lib" \
      -Dispc=false -Dgtest=false -Dplain_cuda=false -Dcudnn=false \
      -Dopencl=false -Ddnnl=false -Dmkl=false -Daccelerate=false
  fi
  echo "Building lc0..."
  ninja -C "$ENG/lc0/build/release"
fi

node "$ROOT/scripts/engine-assets.mjs" maia1 --install

if ! { ldconfig -p 2>/dev/null | grep -q "libgfortran.so.5" || [ -e /usr/lib/libgfortran.so.5 ]; }; then
  echo "Warning: libgfortran.so.5 was not found. lc0 may fail to start." >&2
fi

echo "Maia is ready. Start the server and pick a Maia rating in Kibitz."
