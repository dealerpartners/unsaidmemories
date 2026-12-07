#!/usr/bin/env bash
# Runs on the Lightsail box, piped in by the GitHub Actions workflow.
#
# History: the workflow used to call /home/ubuntu/unsaid/deploy.sh directly and
# broke with exit 127 when that file was not in the box's checkout. The box does
# have /home/ubuntu/unsaid, but it is a stale working tree, so the fix is to sync
# the checkout from origin/main first — that is what brings deploy.sh down — and
# only then run it.
set -euo pipefail
cd "$HOME"

DIR=""
for candidate in "$HOME/unsaid" "$HOME/unsaidmemories" "$HOME/app" /opt/unsaid; do
  if [ -d "$candidate/.git" ]; then DIR="$candidate"; break; fi
done

if [ -z "$DIR" ]; then
  DIR="$(find "$HOME" -maxdepth 3 -type d -name .git -not -path '*/node_modules/*' -printf '%h\n' | head -n 1 || true)"
fi

if [ -z "$DIR" ]; then
  echo "no git checkout on the box; cloning to $HOME/unsaid"
  git clone https://github.com/dealerpartners/unsaidmemories.git "$HOME/unsaid"
  DIR="$HOME/unsaid"
fi

echo "checkout: $DIR"
cd "$DIR"
git remote set-url origin https://github.com/dealerpartners/unsaidmemories.git
git fetch --prune origin main
git reset --hard origin/main
echo "at $(git rev-parse --short HEAD) $(git log -1 --pretty=%s)"

if [ ! -f deploy.sh ]; then
  echo "deploy.sh still missing at $DIR after sync; contents:"
  ls -la "$DIR"
  exit 1
fi

exec bash deploy.sh
