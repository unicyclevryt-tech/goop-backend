#!/bin/bash
# Nightly update for a Goop server (installed by the setup script as a cron job).
# Gets the latest gateway code from GitHub and rebuilds the running services, only when something changed.
cd "$(dirname "$0")/.." || exit 1
echo "== $(date -u '+%Y-%m-%d %H:%M UTC')"
git fetch -q origin main || { echo "Could not reach GitHub"; exit 1; }
if [ "$(git rev-parse HEAD)" = "$(git rev-parse FETCH_HEAD)" ]; then echo "Already up to date"; exit 0; fi
git merge -q --ff-only FETCH_HEAD || { echo "Local changes stop the update; run 'git status' in $(pwd)"; exit 1; }
running=$(sudo docker compose ps --services --status running | tr '\n' ' ')
echo "Updating: $running"
sudo docker compose up -d --build $running && sudo docker image prune -f >/dev/null
echo "Done"
