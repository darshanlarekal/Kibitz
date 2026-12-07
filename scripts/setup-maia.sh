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

if [ ! -f "$ENG/deps/usr/lib/libopenblas.so.0" ]; then
  echo "Fetching OpenBLAS..."
  tmp="$(mktemp -d)"
  if ! curl -fsSL -o "$tmp/openblas.pkg.tar.zst" \
    "https://archlinux.org/packages/extra/x86_64/openblas/download/"; then
    rm -rf "$tmp"
    echo "Failed to download OpenBLAS." >&2
    exit 1
  fi
  if ! bsdtar -xf "$tmp/openblas.pkg.tar.zst" -C "$ENG/deps"; then
    rm -rf "$tmp"
    echo "Downloaded OpenBLAS package is not a valid archive." >&2
    exit 1
  fi
  rm -rf "$tmp"
fi

if [ ! -x "$ENG/lc0/build/release/lc0" ]; then
  if [ ! -d "$ENG/lc0/.git" ]; then
    echo "Cloning lc0..."
    git clone --depth 1 --branch release/0.32 \
      https://github.com/LeelaChessZero/lc0.git "$ENG/lc0"
  fi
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

for rating in 1100 1200 1300 1400 1500 1600 1700 1800 1900; do
  file="$ENG/maia/maia-$rating.pb.gz"
  if [ -s "$file" ] && ! gzip -t "$file" 2>/dev/null; then
    rm -f "$file"
  fi
  if [ ! -s "$file" ]; then
    echo "Fetching Maia $rating..."
    if ! curl -fsSL -o "$file" \
      "https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-$rating.pb.gz"; then
      rm -f "$file"
      echo "Failed to download Maia $rating." >&2
      exit 1
    fi
    if ! gzip -t "$file" 2>/dev/null; then
      rm -f "$file"
      echo "Downloaded Maia $rating is not a valid gzip file." >&2
      exit 1
    fi
  fi
done

if ! { ldconfig -p 2>/dev/null | grep -q "libgfortran.so.5" || [ -e /usr/lib/libgfortran.so.5 ]; }; then
  echo "Warning: libgfortran.so.5 was not found. lc0 may fail to start." >&2
fi

echo "Maia is ready. Start the server and pick a Maia rating in Kibitz."
