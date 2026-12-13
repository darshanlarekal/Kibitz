#!/usr/bin/env bash
# Kibitz interactive setup.
# No root, no cloud. Everything stays in this folder.

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENG="$ROOT/engines"
LOG="${TMPDIR:-/tmp}/kibitz-setup-$(date +%Y%m%d-%H%M%S).log"
SERVER_LOG="${TMPDIR:-/tmp}/kibitz-server.log"
SERVER_PID_FILE="${TMPDIR:-/tmp}/kibitz-server.pid"
SERVER_URL="http://127.0.0.1:4173"
CURRENT_PID=""
YES=0
FORCE=0
NOCOLOR_FLAG=0
DO_START=0
DO_VERIFY=0
DO_STANDARD=0
DO_MAIA=0
DO_MAIA3=0
HELP=0
INTERACTIVE=0
TTY=0
COLOR=1
UNICODE=1
CHOICE=""

mkdir -p "$(dirname "$LOG")" 2>/dev/null || true
: >>"$LOG" 2>/dev/null || LOG=/dev/null
cd "$ROOT" 2>/dev/null || {
  printf 'Cannot enter %s\n' "$ROOT" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --standard) DO_STANDARD=1 ;;
    --maia) DO_MAIA=1 ;;
    --maia3) DO_MAIA3=1 ;;
    --all) DO_STANDARD=1; DO_MAIA=1; DO_MAIA3=1 ;;
    --verify) DO_VERIFY=1 ;;
    --start) DO_START=1 ;;
    --yes|-y) YES=1 ;;
    --force) FORCE=1 ;;
    --no-color) NOCOLOR_FLAG=1 ;;
    --help|-h) HELP=1 ;;
    *)
      printf 'Unknown option: %s\nTry --help.\n' "$1" >&2
      exit 2
      ;;
  esac
  shift
done

[ -t 1 ] && TTY=1
[ -t 0 ] && INTERACTIVE=1

if [ "$TTY" -eq 0 ] || [ "$NOCOLOR_FLAG" -eq 1 ] || [ -n "${NO_COLOR:-}" ]; then
  COLOR=0
fi

if [ "$COLOR" -eq 1 ]; then
  RESET=$'\033[0m'
  BOLD=$'\033[1m'
  DIM=$'\033[2m'
  GOLD=$'\033[38;5;179m'
  GREEN=$'\033[38;5;114m'
  RED=$'\033[38;5;203m'
  YELLOW=$'\033[38;5;180m'
  BLUE=$'\033[38;5;110m'
  GRAY=$'\033[38;5;245m'
  WHITE=$'\033[97m'
else
  RESET=""
  BOLD=""
  DIM=""
  GOLD=""
  GREEN=""
  RED=""
  YELLOW=""
  BLUE=""
  GRAY=""
  WHITE=""
fi

if command -v locale >/dev/null 2>&1 && locale charmap 2>/dev/null | grep -qi 'utf-\?8'; then
  UNICODE=1
else
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
    *UTF-8*|*utf8*|*UTF8*) UNICODE=1 ;;
    *) UNICODE=0 ;;
  esac
fi

if [ "$UNICODE" -eq 1 ]; then
  SYM_STEP="◆"
  SYM_OK="✓"
  SYM_BAD="✗"
  SYM_WARN="!"
  TL="┌"
  TR="┐"
  BL="└"
  BR="┘"
  HH="─"
  VV="│"
  ARROW="▸"
else
  SYM_STEP="*"
  SYM_OK="+"
  SYM_BAD="x"
  SYM_WARN="!"
  TL="+"
  TR="+"
  BL="+"
  BR="+"
  HH="-"
  VV="|"
  ARROW=">"
fi

repeat() {
  local count="$1" char="$2" out="" i
  for ((i = 0; i < count; i++)); do out+="$char"; done
  printf '%s' "$out"
}

section() {
  printf '\n  %s%s%s\n' "$BOLD$GOLD" "$1" "$RESET"
}

divider() {
  printf '  %s%s%s\n' "$GRAY" "$(repeat 60 "$HH")" "$RESET"
}

ok() {
  printf '  %s%s%s %s\n' "$GREEN" "$SYM_OK" "$RESET" "$*"
}

warn() {
  printf '  %s%s%s %s\n' "$YELLOW" "$SYM_WARN" "$RESET" "$*"
}

fail() {
  printf '  %s%s%s %s\n' "$RED" "$SYM_BAD" "$RESET" "$*"
}

info() {
  printf '  %s%s%s\n' "$GRAY" "$*" "$RESET"
}

box_top() {
  printf '  %s%s%s%s%s\n' "$GRAY" "$TL" "$(repeat 60 "$HH")" "$TR" "$RESET"
}

box_row() {
  local text="$1"
  if [ "${#text}" -gt 58 ]; then
    text="${text:0:55}..."
  fi
  printf '  %s%s%s %-58s %s%s%s\n' "$GRAY" "$VV" "$RESET" "$text" "$GRAY" "$VV" "$RESET"
}

box_bottom() {
  printf '  %s%s%s%s%s\n' "$GRAY" "$BL" "$(repeat 60 "$HH")" "$BR" "$RESET"
}

banner() {
  printf '\n'
  if [ "$UNICODE" -eq 1 ]; then
    printf '%s%s\n' "$GOLD$BOLD" "  ██╗  ██╗██╗██████╗ ██╗████████╗███████╗"
    printf '%s\n' "  ██║ ██╔╝██║██╔══██╗██║╚══██╔══╝╚══███╔╝"
    printf '%s\n' "  █████╔╝ ██║██████╔╝██║   ██║     ███╔╝"
    printf '%s\n' "  ██╔═██╗ ██║██╔══██╗██║   ██║   ███╔╝"
    printf '%s\n' "  ██║  ██╗██║██████╔╝██║   ██║  ███████╗"
    printf '%s\n' "  ╚═╝  ╚═╝╚═╝╚═════╝ ╚═╝   ╚═╝  ╚══════╝"
    printf '%s' "$RESET"
  else
    printf '%s%s%s\n' "$GOLD$BOLD" "  K I B I T Z" "$RESET"
  fi
  printf '  %sLocal chess coach for lichess and chess.com%s\n' "$GRAY" "$RESET"
  divider
}

pause() {
  [ "$INTERACTIVE" -eq 1 ] || return 0
  printf '\n  %sPress Enter to continue%s ' "$GRAY" "$RESET"
  read -r _ || true
}

confirm() {
  local prompt="$1" default="${2:-y}" answer
  [ "$YES" -eq 1 ] && return 0
  [ "$INTERACTIVE" -eq 1 ] || return 0
  if [ "$default" = "y" ]; then
    printf '  %s%s%s [Y/n] ' "$GOLD" "$prompt" "$RESET"
  else
    printf '  %s%s%s [y/N] ' "$GOLD" "$prompt" "$RESET"
  fi
  read -r answer || answer=""
  answer="${answer:-$default}"
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

confirm_reset() {
  local answer
  printf '  %sType reset to confirm:%s ' "$RED" "$RESET"
  read -r answer || answer=""
  [ "$answer" = "reset" ]
}

have() {
  command -v "$1" >/dev/null 2>&1
}

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || printf '0'
}

disk_mb() {
  df -Pk "$ROOT" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'
}

require_disk() {
  local need="$1" free
  free="$(disk_mb)"
  if [ -z "$free" ] || ! printf '%s' "$free" | grep -q '^[0-9]\+$'; then
    warn "Could not read free disk space. Continuing."
    return 0
  fi
  if [ "$free" -lt "$need" ]; then
    fail "Not enough disk space: need about ${need} MB, have ${free} MB."
    return 1
  fi
  ok "Disk space: ${free} MB free."
}

health_desc() {
  have node || return 1
  node --input-type=commonjs -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then(r => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then(j => {
        if (j.service !== "kibitz" || j.ok !== true || typeof j.ready !== "boolean") {
          throw new Error();
        }
        process.stdout.write((j.label || j.engine) + (j.ready ? " ready" : " loading"));
      })
      .catch(() => { process.exitCode = 1; });
  ' "$SERVER_URL/api/health" 2>/dev/null
}

health_ok() {
  health_desc >/dev/null
}

port_busy() {
  if have ss; then
    ss -ltn 2>/dev/null | grep -q ':4173[[:space:]]'
  elif have lsof; then
    lsof -nP -iTCP:4173 -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}

run_step() {
  local label="$1" start elapsed status=0 pid frames frame i
  shift
  start="$(date +%s)"
  {
    printf '\n== %s ==\n' "$label"
  } >>"$LOG" 2>&1

  printf '  %s%s%s %s' "$GOLD" "$SYM_STEP" "$RESET" "$label"
  if [ "$TTY" -eq 0 ]; then
    printf '\n'
    if "$@" >>"$LOG" 2>&1; then
      status=0
    else
      status=$?
    fi
  else
    "$@" >>"$LOG" 2>&1 &
    pid=$!
    CURRENT_PID="$pid"
    if [ "$UNICODE" -eq 1 ]; then
      frames="⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
    else
      frames='|/-\\'
    fi
    i=0
    while kill -0 "$pid" 2>/dev/null; do
      frame="${frames:$((i % ${#frames})):1}"
      printf '\r  %s%s%s %s' "$GOLD" "$frame" "$RESET" "$label"
      i=$((i + 1))
      sleep 0.1
    done
    wait "$pid" || status=$?
    CURRENT_PID=""
    printf '\r\033[2K'
  fi

  elapsed=$(( $(date +%s) - start ))
  if [ "$status" -eq 0 ]; then
    printf '  %s%s%s %s %s(%ss)%s\n' "$GREEN" "$SYM_OK" "$RESET" "$label" "$GRAY" "$elapsed" "$RESET"
    return 0
  fi

  printf '  %s%s%s %s\n' "$RED" "$SYM_BAD" "$RESET" "$label"
  info "Last lines from the log:"
  tail -n 14 "$LOG" 2>/dev/null | sed 's/^/      /'
  info "Full log: $LOG"
  return 1
}

check_core() {
  local problems=0 major
  if ! have node; then
    fail "Node.js was not found. Install Node 18 or newer."
    problems=$((problems + 1))
  else
    major="$(node_major)"
    if [ "${major:-0}" -lt 18 ]; then
      fail "Node $(node -v) is too old. Node 18 or newer is required."
      problems=$((problems + 1))
    else
      ok "Node $(node -v)"
    fi
  fi
  if ! have npm; then
    fail "npm was not found. It normally ships with Node."
    problems=$((problems + 1))
  else
    ok "npm $(npm -v 2>/dev/null || printf '?')"
  fi
  if [ ! -f "$ROOT/package.json" ]; then
    fail "package.json is missing. Run this script from the project."
    problems=$((problems + 1))
  fi
  if [ ! -w "$ROOT" ]; then
    fail "The project folder is not writable."
    problems=$((problems + 1))
  fi
  [ "$problems" -eq 0 ]
}

build_extension() {
  run_step "Building the extension" npm run build:ext || return 1
  run_step "Checking generated scripts" bash -c 'node --check extension/content.js && node --check extension/chesscom-content.js' || return 1
  run_step "Building browser packages" npm run build:packages
}

setup_standard() {
  section "Core extension"
  if ! check_core; then
    info "Fix the items above, then run the setup again."
    return 1
  fi

  if [ "$(id -u)" -eq 0 ]; then
    warn "You are running as root. Files may end up owned by root."
    confirm "Continue anyway?" n || return 1
  fi

  require_disk 300 || return 1

  if [ -d node_modules/chess.js ] && [ -d node_modules/stockfish ] && [ -d node_modules/cm-chessboard ] && [ "$FORCE" -eq 0 ]; then
    ok "Node dependencies already installed."
  else
    run_step "Installing Node dependencies" npm install --no-audit --no-fund || return 1
  fi

  build_extension || return 1

  local missing=0
  for file in extension/content.js extension/chesscom-content.js extension/background.js extension/manifest.json dist/chromium/manifest.json dist/firefox/manifest.json; do
    if [ ! -f "$file" ]; then
      fail "Missing build output: $file"
      missing=1
    fi
  done
  [ "$missing" -eq 0 ] || return 1

  if ! grep -q 'chesscom-content.js' extension/manifest.json; then
    warn "chess.com content script is not listed in the manifest."
  fi

  ok "Extension ready."
  return 0
}

setup_maia1() {
  section "Maia 1 (lc0)"
  local lc0="$ENG/lc0/build/release/lc0"
  local openblas="$ENG/deps/usr/lib/libopenblas.so.0"
  local count=0

  count="$(find "$ENG/maia" -maxdepth 1 -type f -name 'maia-*.pb.gz' 2>/dev/null | wc -l | tr -d ' ')"
  if [ -x "$lc0" ] && [ -f "$openblas" ] && [ "${count:-0}" -ge 9 ]; then
    node "$SCRIPT_DIR/engine-assets.mjs" maia1 || {
      fail "Maia 1 verification failed. Check the files above before reinstalling."
      return 1
    }
    ok "Maia 1 already installed with 9 rating networks."
    return 0
  fi

  if [ "$(uname -m)" != "x86_64" ]; then
    fail "Maia 1 setup currently supports x86_64 only."
    return 1
  fi

  local missing=()
  local cmd
  for cmd in node curl git meson ninja g++ bsdtar; do
    have "$cmd" || missing+=("$cmd")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    fail "Missing build tools: ${missing[*]}"
    info "Arch: sudo pacman -S --needed meson ninja gcc libarchive curl git"
    return 1
  fi

  if ! have pacman; then
    warn "This setup downloads the Arch x86_64 OpenBLAS package."
    warn "On other distributions, install OpenBLAS and its headers first."
    confirm "Continue anyway?" n || return 1
  fi

  require_disk 900 || return 1

  if ! run_step "Installing lc0, OpenBLAS and the nine Maia networks" bash scripts/setup-maia.sh; then
    info "If a previous build was interrupted, use option 7 (Repair / reset)."
    return 1
  fi

  count="$(find "$ENG/maia" -maxdepth 1 -type f -name 'maia-*.pb.gz' 2>/dev/null | wc -l | tr -d ' ')"
  if [ ! -x "$lc0" ]; then
    fail "lc0 binary was not produced."
    info "Use option 7 to reset Maia 1 and try again."
    return 1
  fi
  if [ "${count:-0}" -lt 9 ]; then
    warn "Only ${count} of 9 Maia networks were found."
  else
    ok "Maia 1 ready: 9 networks."
    node "$SCRIPT_DIR/engine-assets.mjs" versions maia1 || return 1
  fi
  if ! ldconfig -p 2>/dev/null | grep -q 'libgfortran.so.5'; then
    warn "libgfortran.so.5 was not found. lc0 may fail to start."
    info "Arch: sudo pacman -S gcc-fortran"
  fi
  return 0
}

setup_maia3() {
  section "Maia 3 (PyTorch)"
  local py="$ENG/maia3-venv/bin/python"
  local marker="$ENG/maia3.ready"

  if [ -x "$py" ] && [ -f "$marker" ]; then
    node "$SCRIPT_DIR/engine-assets.mjs" maia3 || {
      fail "Maia 3 verification failed. Check the files above before reinstalling."
      return 1
    }
    if "$py" -c 'import torch, maia3' >/dev/null 2>&1; then
      ok "Maia 3 already installed."
      return 0
    fi
  fi

  if ! have uv && ! have python3; then
    fail "Python 3 is required for Maia 3."
    return 1
  fi
  if ! have uv; then
    warn "uv is not installed. The fallback uses python3, which may not have PyTorch wheels."
    confirm "Continue with python3?" n || return 1
  fi

  require_disk 4000 || return 1

  if ! run_step "Installing CPU PyTorch, the maia3 engine and checkpoints" bash scripts/setup-maia3.sh; then
    info "If a previous install was interrupted, use option 7 to reset Maia 3."
    return 1
  fi

  if [ ! -x "$py" ] || [ ! -f "$marker" ]; then
    fail "Maia 3 setup did not finish cleanly."
    return 1
  fi
  if ! "$py" -c 'import torch, maia3' >/dev/null 2>&1; then
    fail "The Python environment cannot import torch and maia3."
    return 1
  fi

  local cache
  cache="$(du -sh "$ENG/maia3-hf" 2>/dev/null | awk '{ print $1 }')"
  ok "Maia 3 ready. Model cache: ${cache:-unknown}."
  node "$SCRIPT_DIR/engine-assets.mjs" versions maia3 || return 1
  return 0
}

setup_all() {
  setup_standard || return 1
  setup_maia1 || return 1
  setup_maia3 || return 1
  return 0
}

install_help() {
  section "Load the extension"
  box_top
  box_row "Chromium package"
  box_row "  $ROOT/dist/chromium"
  box_row "Firefox package"
  box_row "  $ROOT/dist/firefox"
  box_bottom
  info "Chromium: chrome://extensions -> Developer mode -> Load unpacked."
  info "          Choose $ROOT/dist/chromium or $ROOT/extension."
  info "Firefox:  about:debugging#/runtime/this-firefox"
  info "          Load Temporary Add-on -> dist/firefox/manifest.json."
  info "Reload the extension after every rebuild, then refresh the site."
  info "If the browser asks for local network access, allow it."
  info "The toolbar popup holds engines, Maia 3 ratings, temperature and Top P."
}

summary() {
  local version="-" health="" maia1="not installed" maia3="not installed" cache=""
  version="$(grep -o '"version": "[^"]*"' extension/manifest.json 2>/dev/null | head -1 | cut -d'"' -f4)"
  health="$(health_desc 2>/dev/null || true)"

  local count
  count="$(find "$ENG/maia" -maxdepth 1 -type f -name 'maia-*.pb.gz' 2>/dev/null | wc -l | tr -d ' ')"
  [ "${count:-0}" -ge 9 ] && maia1="1100 to 1900"
  if [ -f "$ENG/maia3.ready" ]; then
    cache="$(du -sh "$ENG/maia3-hf" 2>/dev/null | awk '{ print $1 }')"
    count="$(find "$ENG/maia3-hf" -name 'maia3-*.pt' 2>/dev/null | wc -l | tr -d ' ')"
    maia3="${count:-0} checkpoints${cache:+ ($cache)}"
  fi

  section "Ready"
  box_top
  box_row "Extension      ${version}"
  box_row "Server         ${health:-not running}"
  box_row "Maia 1         ${maia1}"
  box_row "Maia 3         ${maia3}"
  box_bottom
  info "Server: $SERVER_URL"
  if [ -z "$health" ]; then
    info "Start it with option 6, or run npm start."
  fi
}

doctor() {
  local problems=0 warnings=0 version count desc free
  section "System"
  info "$(uname -s) $(uname -m)"
  if [ -r /etc/os-release ]; then
    info "$( . /etc/os-release 2>/dev/null; printf '%s' "${PRETTY_NAME:-}" )"
  fi
  if have node; then
    ok "Node $(node -v)"
  else
    fail "Node not found"
    problems=$((problems + 1))
  fi
  if have npm; then
    ok "npm $(npm -v 2>/dev/null || printf '?')"
  else
    fail "npm not found"
    problems=$((problems + 1))
  fi
  if have uv; then
    ok "uv $(uv --version 2>/dev/null | awk '{ print $2 }')"
  else
    info "uv not found (needed only to install Maia 3)"
  fi
  free="$(disk_mb)"
  if [ -n "$free" ]; then
    info "Disk: ${free} MB free"
  fi

  section "Extension"
  if [ -f package.json ]; then ok "package.json"; else fail "package.json missing"; problems=$((problems + 1)); fi
  if [ -d node_modules/chess.js ] && [ -d node_modules/stockfish ] && [ -d node_modules/cm-chessboard ]; then
    ok "Node dependencies"
  else
    warn "Node dependencies missing"
    warnings=$((warnings + 1))
  fi
  if [ -f extension/content.js ] && [ -f extension/chesscom-content.js ]; then
    version="$(grep -o '"version": "[^"]*"' extension/manifest.json 2>/dev/null | head -1 | cut -d'"' -f4)"
    ok "Content scripts (v${version:-?})"
    if grep -q 'chesscom-content.js' extension/manifest.json; then
      ok "chess.com content script registered"
    else
      warn "chess.com content script missing from the manifest"
      warnings=$((warnings + 1))
    fi
    if have node && node scripts/build-extension.mjs --check >/dev/null 2>&1; then
      ok "Bundles match their sources"
    else
      warn "Bundles are out of date. Run npm run build:ext."
      warnings=$((warnings + 1))
    fi
  else
    warn "Extension has not been built"
    warnings=$((warnings + 1))
  fi

  section "Server"
  if desc="$(health_desc)"; then
    ok "Running: $desc"
    info "$SERVER_URL"
  elif port_busy; then
    warn "Port 4173 is in use but /api/health did not answer"
    warnings=$((warnings + 1))
  else
    warn "Not running (start with npm start or option 6)"
    warnings=$((warnings + 1))
  fi

  section "Maia 1"
  count="$(find "$ENG/maia" -maxdepth 1 -type f -name 'maia-*.pb.gz' 2>/dev/null | wc -l | tr -d ' ')"
  if [ -x "$ENG/lc0/build/release/lc0" ]; then
    ok "lc0 binary"
    if node "$SCRIPT_DIR/engine-assets.mjs" maia1; then
      ok "Local OpenBLAS and 9 Maia networks verified"
    else
      fail "Maia 1 verification failed"
      problems=$((problems + 1))
    fi
    if ldconfig -p 2>/dev/null | grep -q 'libgfortran.so.5' || [ -e /usr/lib/libgfortran.so.5 ]; then
      ok "libgfortran"
    else
      warn "libgfortran.so.5 missing, lc0 may not start"
      warnings=$((warnings + 1))
    fi
  else
    info "lc0 not installed (optional)"
    if [ "${count:-0}" -gt 0 ]; then
      warn "${count} Maia networks present without lc0"
      warnings=$((warnings + 1))
    fi
  fi

  section "Maia 3"
  if [ -x "$ENG/maia3-venv/bin/python" ]; then
    ok "Python environment"
    if ! node "$SCRIPT_DIR/engine-assets.mjs" maia3; then
      fail "Maia 3 verification failed"
      problems=$((problems + 1))
    elif "$ENG/maia3-venv/bin/python" -c 'import torch, maia3' >/dev/null 2>&1; then
      ok "torch and maia3 import"
    else
      warn "Python environment cannot import torch and maia3"
      warnings=$((warnings + 1))
    fi
    if [ -f "$ENG/maia3.ready" ]; then
      ok "Setup marker"
    else
      warn "Setup marker missing"
      warnings=$((warnings + 1))
    fi
  elif [ -f "$ENG/maia3.ready" ]; then
    warn "Setup marker exists but the Python environment is missing"
    warnings=$((warnings + 1))
  else
    info "Python environment not installed (optional)"
  fi
  count="$(find "$ENG/maia3-hf" -name 'maia3-*.pt' 2>/dev/null | wc -l | tr -d ' ')"
  free="$(du -sh "$ENG/maia3-hf" 2>/dev/null | awk '{ print $1 }')"
  if [ "${count:-0}" -gt 0 ]; then
    ok "${count} Maia 3 checkpoints${free:+ ($free)}"
  elif [ -x "$ENG/maia3-venv/bin/python" ]; then
    warn "No Maia 3 checkpoints cached"
    warnings=$((warnings + 1))
  else
    info "No Maia 3 checkpoints cached (optional)"
  fi

  section "Browser"
  info "Load the extension folder once, then reload the card after each rebuild."
  info "Allow local network access on lichess.org and chess.com."

  printf '\n'
  if [ "$problems" -eq 0 ]; then
    ok "Core looks healthy. ${warnings} warning(s)."
    return 0
  fi
  fail "${problems} core problem(s), ${warnings} warning(s)."
  return 1
}

start_server() {
  section "Coach server"
  local desc
  if desc="$(health_desc)"; then
    ok "Already running: $desc"
    info "$SERVER_URL"
    return 0
  fi
  if port_busy; then
    fail "Port 4173 is in use, but it is not answering as Kibitz."
    if have ss; then
      ss -ltnp 2>/dev/null | grep ':4173[[:space:]]' | sed 's/^/      /'
    fi
    return 1
  fi
  if ! have node; then
    fail "Node is not installed."
    return 1
  fi

  if have setsid; then
    setsid node server.js >"$SERVER_LOG" 2>&1 < /dev/null &
  else
    nohup node server.js >"$SERVER_LOG" 2>&1 < /dev/null &
  fi
  local pid=$!
  printf '%s\n' "$pid" >"$SERVER_PID_FILE" 2>/dev/null || true

  local i
  for i in $(seq 1 24); do
    desc="$(health_desc)" && break
    sleep 0.5
  done

  if [ -n "$desc" ]; then
    ok "Server running: $desc"
    info "$SERVER_URL"
    info "PID $pid  Log $SERVER_LOG"
    info "Stop with: kill $(cat "$SERVER_PID_FILE" 2>/dev/null || printf '%s' "$pid")"
    return 0
  fi

  fail "The server did not answer on $SERVER_URL."
  info "Last lines from $SERVER_LOG:"
  tail -n 14 "$SERVER_LOG" 2>/dev/null | sed 's/^/      /'
  return 1
}

repair_menu() {
  local choice answer
  while true; do
    section "Repair / reset"
    box_top
    box_row "1   Rebuild the extension"
    box_row "2   Reset Maia 1 (lc0, OpenBLAS, networks)"
    box_row "3   Reset Maia 3 (venv, checkpoints)"
    box_row "4   Reset all engines"
    box_row "0   Back"
    box_bottom
    printf '  %s%s%s Choose [0-4]: ' "$GOLD" "$ARROW" "$RESET"
    read -r choice || return 0
    case "$choice" in
      1)
        if build_extension; then install_help; fi
        ;;
      2)
        if confirm_reset; then
          rm -rf -- "$ENG/lc0" "$ENG/deps" "$ENG/maia"
          ok "Maia 1 removed."
        else
          info "Cancelled."
        fi
        ;;
      3)
        if confirm_reset; then
          rm -rf -- "$ENG/maia3-venv" "$ENG/maia3-hf" "$ENG/maia3.ready"
          ok "Maia 3 removed."
        else
          info "Cancelled."
        fi
        ;;
      4)
        if confirm_reset; then
          rm -rf -- "$ENG/lc0" "$ENG/deps" "$ENG/maia"
          rm -rf -- "$ENG/maia3-venv" "$ENG/maia3-hf" "$ENG/maia3.ready"
          ok "All engines removed."
        else
          info "Cancelled."
        fi
        ;;
      0) return 0 ;;
      *) warn "Pick 0 to 4." ;;
    esac
    if health_ok; then
      warn "Restart the server after a reset so it does not keep stale engine paths."
    fi
    pause
  done
}

menu() {
  local choice
  while true; do
    printf '\n'
    section "Setup"
    box_top
    box_row "1   Standard setup      Node dependencies + extension"
    box_row "2   Add Maia 1          lc0 + 9 human networks"
    box_row "3   Add Maia 3          PyTorch + 5M / 23M / 79M"
    box_row "4   Everything          standard + both Maia"
    box_row "5   Doctor              inspect, change nothing"
    box_row "6   Start server        http://localhost:4173"
    box_row "7   Repair / reset      rebuild or clear engines"
    box_row "0   Exit"
    box_bottom
    printf '  %s%s%s Choose [0-7]: ' "$GOLD" "$ARROW" "$RESET"
    if ! read -r choice; then
      printf '\n'
      return 0
    fi
    case "$choice" in
      1)
        if setup_standard; then summary; install_help; fi
        pause
        ;;
      2)
        if setup_maia1; then summary; fi
        pause
        ;;
      3)
        if setup_maia3; then summary; fi
        pause
        ;;
      4)
        if setup_all; then summary; install_help; fi
        pause
        ;;
      5)
        doctor || true
        pause
        ;;
      6)
        start_server || true
        pause
        ;;
      7)
        repair_menu
        ;;
      0)
        printf '\n  %sGood luck at the board.%s\n\n' "$GOLD" "$RESET"
        return 0
        ;;
      *)
        warn "Pick a number from 0 to 7."
        ;;
    esac
  done
}

usage() {
  printf '%sKibitz setup%s\n\n' "$BOLD$GOLD" "$RESET"
  printf '  Interactive by default. Flags run a single path without the menu.\n\n'
  printf '  --standard   Node dependencies and extension build\n'
  printf '  --maia       Maia 1: lc0, OpenBLAS and 9 networks\n'
  printf '  --maia3      Maia 3: CPU PyTorch and 5M/23M/79M checkpoints\n'
  printf '  --all        all three of the above\n'
  printf '  --verify     doctor, changes nothing\n'
  printf '  --start      start the coach server\n'
  printf '  --yes        accept setup prompts\n'
  printf '  --force      reinstall Node dependencies and rebuild\n'
  printf '  --no-color   plain output\n'
  printf '  --help       this text\n'
}

trap 'printf "\n"; if [ -n "${CURRENT_PID:-}" ]; then kill "$CURRENT_PID" 2>/dev/null || true; wait "$CURRENT_PID" 2>/dev/null || true; fi; printf "  %sCancelled.%s Nothing outside the current step was changed.\n  Log: %s\n" "$YELLOW" "$RESET" "$LOG"; exit 130' INT TERM

if [ "$HELP" -eq 1 ]; then
  usage
  exit 0
fi

banner

if [ "$DO_VERIFY" -eq 1 ] && [ "$DO_STANDARD" -eq 0 ] && [ "$DO_MAIA" -eq 0 ] && [ "$DO_MAIA3" -eq 0 ] && [ "$DO_START" -eq 0 ]; then
  doctor
  exit $?
fi

if [ "$DO_STANDARD" -eq 0 ] && [ "$DO_MAIA" -eq 0 ] && [ "$DO_MAIA3" -eq 0 ] && [ "$DO_START" -eq 0 ] && [ "$DO_VERIFY" -eq 0 ]; then
  if [ "$INTERACTIVE" -eq 0 ]; then
    usage
    exit 1
  fi
  printf '  %sThis installer sets up the local coach without root.%s\n' "$GRAY" "$RESET"
  printf '  %sIt can build the extension, add Maia engines and verify the install.%s\n' "$GRAY" "$RESET"
  menu
  exit 0
fi

STATUS=0
if [ "$DO_STANDARD" -eq 1 ]; then
  setup_standard || STATUS=1
fi
if [ "$STATUS" -eq 0 ] && [ "$DO_MAIA" -eq 1 ]; then
  setup_maia1 || STATUS=1
fi
if [ "$STATUS" -eq 0 ] && [ "$DO_MAIA3" -eq 1 ]; then
  setup_maia3 || STATUS=1
fi
if [ "$STATUS" -eq 0 ] && [ "$DO_VERIFY" -eq 1 ]; then
  doctor || STATUS=1
fi

if [ "$STATUS" -eq 0 ]; then
  summary
  if [ "$DO_STANDARD" -eq 1 ] || [ "$DO_MAIA" -eq 1 ] || [ "$DO_MAIA3" -eq 1 ]; then
    install_help
  fi
  if [ "$DO_START" -eq 1 ] || { [ "$INTERACTIVE" -eq 1 ] && ! health_ok && confirm "Start the coach server now?" y; }; then
    start_server || STATUS=1
  fi
else
  fail "Setup stopped. Fix the item above and run it again."
  info "Log: $LOG"
fi

exit "$STATUS"
