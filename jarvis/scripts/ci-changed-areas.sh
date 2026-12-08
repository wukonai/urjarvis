#!/usr/bin/env bash
# Reads changed paths, one per line, on stdin and prints the CI jobs they need as GitHub step
# outputs (dsh=, bot=, winbridge=, each true or false). Used by .github/workflows/ci.yml.
set -euo pipefail

dsh=false
bot=false
winbridge=false
while IFS= read -r path; do
  case "$path" in
    .github/workflows/ci.yml | jarvis/scripts/ci-changed-areas.sh)
      dsh=true bot=true winbridge=true ;;
    jarvis/bot/*) bot=true ;;
    jarvis/winbridge/*) winbridge=true ;;
    *.md | docs/* | .agents/* | website/* | .github/workflows/release-desktop.yml) ;;
    *) dsh=true ;;
  esac
done
printf 'dsh=%s\nbot=%s\nwinbridge=%s\n' "$dsh" "$bot" "$winbridge"
