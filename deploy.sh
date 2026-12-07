#!/usr/bin/env bash
# Runs ON the Lightsail instance (invoked by the GitHub Actions deploy
# workflow over SSH, or by hand). Pulls main, installs, builds, stages
# the standalone bundle, restarts the service, and health-checks it.
set -euo pipefail
export PATH="$HOME/.bun/bin:$PATH"

cd /home/ubuntu/unsaid
git fetch origin main
git reset --hard origin/main

bun install
bun scripts/gen-taxonomy.mjs
# The previous deploy's staged standalone bundle lives inside .next/;
# the build's cleanup chokes on it (ENOTEMPTY). Remove it first — with
# the service stopped, because the running server writes its cache into
# the bundle and the delete fails partway, corrupting it.
# Keep the build that is currently serving so a failed build can be rolled
# back instead of leaving the site on a stopped service (what happened on
# 2026-12-07: build ran with the service down and the health check had
# nothing to fall back to).
PREV=.next/standalone.prev
sudo systemctl stop unsaid || true
rm -rf "$PREV"
if [ -d .next/standalone ]; then mv .next/standalone "$PREV"; fi
restore_previous() {
  echo "build or health check failed; restoring the previous bundle" >&2
  sudo rm -rf .next/standalone
  if [ -d "$PREV" ]; then sudo mv "$PREV" .next/standalone; fi
  sudo systemctl restart unsaid || true
}
trap restore_previous ERR
bun run build

# Next standalone output needs public/ and .next/static beside server.js.
cp -r public .next/standalone/
mkdir -p .next/standalone/.next
cp -r .next/static .next/standalone/.next/

sudo systemctl restart unsaid

for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:3000/ >/dev/null; then
    trap - ERR
    sudo rm -rf "$PREV"
    echo "deploy healthy"
    exit 0
  fi
  sleep 2
done
echo "health check failed after restart" >&2
restore_previous
exit 1
