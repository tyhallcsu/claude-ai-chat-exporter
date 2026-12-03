#!/usr/bin/env bash
# D1: `npm test` fails on Node 22, the version the new CI workflow pins.
# harness.js unrefs real timers, so the event loop drains while the DOM
# fallback awaits its 1.8 s copy timeout; node:test cancels 19 tests and exits 1.
# Exits non-zero while the defect exists, zero once the suite passes on Node 22.
set -u
NODE22_BIN=""
for d in "$HOME"/.nvm/versions/node/v22.*/bin; do
  [ -x "$d/node" ] && NODE22_BIN="$d"
done
if [ -n "$NODE22_BIN" ]; then export PATH="$NODE22_BIN:$PATH"; fi
major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$major" != "22" ]; then
  echo "D1 repro needs Node 22 (CI version); found $(node -v)" >&2
  exit 2
fi
echo "Using node $(node -v)"
out="$(npm test 2>&1)"; rc=$?
printf '%s\n' "$out" | grep -E '^# (tests|pass|fail|cancelled)'
if [ "$rc" -ne 0 ]; then
  echo "D1 REPRODUCED: npm test exited $rc on Node 22"
  exit 1
fi
echo "D1 fixed: npm test passes on Node 22"
