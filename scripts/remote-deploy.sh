#!/usr/bin/env bash
# Runs on the Lightsail box, piped in by the GitHub Actions workflow.
#
# The workflow used to hardcode /home/ubuntu/unsaid/deploy.sh, which stopped
# existing when the checkout moved — every run since then failed with exit 127
# before doing any work. This finds the checkout instead of assuming a path.
set -euo pipefail
cd "$HOME"

SCRIPT="$(find "$HOME" -maxdepth 4 -type f -name deploy.sh -not -path '*/node_modules/*' -print -quit || true)"
if [ -z "$SCRIPT" ]; then
  echo "no deploy.sh under $HOME; directories with a package.json:"
  find "$HOME" -maxdepth 3 -name package.json -not -path '*/node_modules/*' -printf '%h\n' || true
  echo "cloning a fresh checkout to $HOME/unsaid"
  git clone https://github.com/dealerpartners/unsaidmemories.git "$HOME/unsaid"
  SCRIPT="$HOME/unsaid/deploy.sh"
fi

echo "running $SCRIPT"
cd "$(dirname "$SCRIPT")"
exec bash "$SCRIPT"
