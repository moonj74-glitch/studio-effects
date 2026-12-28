#!/usr/bin/env bash
# Run from a new patched scratch copy; the first argument is the unmodified baseline.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=$(cd "$1" && pwd)
export BASE
[[ "$ROOT" != "$BASE" && -f "$BASE/src/standalone.js" ]] || exit 2
OUT=$(mktemp -d "$ROOT/../studio-results-XXXXXXXX")
export TMPDIR="$OUT"
echo "Results: $OUT"
V="$ROOT/verification"
BIN="$ROOT/native/build/Release"
mkdir -p "$BIN"
for file in se-standalone.exe se-effects-standalone.exe; do
  if [[ -e "$BIN/$file" ]]; then echo 'Use a fresh scratch copy; refusing to overwrite an executable.'; exit 2; fi
done
cd "$OUT"
g++ -std=c++17 -O2 "$BASE/native/src/standalone_main.cpp" -o baseT
g++ -std=c++17 -O2 "$BASE/native/src/effects_standalone.cpp" -o baseFX
g++ -std=c++17 -O2 -Wall -Wextra "$ROOT/native/src/standalone_main.cpp" -o "$BIN/se-standalone.exe"
g++ -std=c++17 -O2 -Wall -Wextra "$ROOT/native/src/effects_standalone.cpp" -o "$BIN/se-effects-standalone.exe"
for pair in standalone_main:nativeT effects_standalone:nativeFX; do
  g++ -std=c++17 -O1 "$ROOT/native/src/${pair%:*}.cpp" "$V/io.cpp" -Wl,--wrap=fwrite,--wrap=fclose -o "inject-${pair#*:}"
done
g++ -std=c++17 -O2 -I"$ROOT/native/src" "$V/native.cpp" -o matrix
g++ -std=c++17 -O2 -I"$ROOT/native/src" "$V/boundary.cpp" -o boundary
./matrix | tee matrix.log
./boundary | tee boundary.log
(cd "$ROOT"; node --test) | tee suite.tap
node "$V/break.js" | tee faults.log
node "$V/race.js" | tee races.log
node "$V/compare.js" comparisons.csv | tee comparisons.log
node "$V/decay.js" | tee tails.log
if [[ "${2:-}" != "--without-long-sweep" ]]; then
  node "$V/sweep.js" | tee sweep.log
else
  echo 'Long JS sweep not run by this command.'
fi
