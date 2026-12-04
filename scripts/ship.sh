#!/usr/bin/env bash
# Test the exact commit, push it, wait for CI.
# CI is read with `gh api` (REST), which works from a laptop and from the cloud container;
# `gh run list` / `gh run watch` use paths the cloud proxy refuses.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

[ "$(git branch --show-current)" = main ] || { echo "not on main"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "tree not clean: commit first"; exit 1; }
git fetch -q origin main
git merge-base --is-ancestor origin/main HEAD || { echo "origin/main has newer commits: git pull --rebase first"; exit 1; }

sha=$(git rev-parse HEAD)
log=$(mktemp)
for s in typecheck lint test build; do
  npm run -s "$s" >"$log" 2>&1 || { echo "FAIL: $s"; tail -n 40 "$log"; exit 1; }
  echo "ok: $s"
done
[ "$(git rev-parse HEAD)" = "$sha" ] && [ -z "$(git status --porcelain)" ] || { echo "tree changed during checks"; exit 1; }

git push origin main
command -v gh >/dev/null || { echo "pushed $sha; gh missing, CHECK CI BY HAND"; exit 2; }
# A renamed repo keeps working for git, but the API path for the old name fails behind the cloud proxy. So try
# the origin's name first, then the name in the README's CI badge (always the current one).
origin_repo=$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
badge_repo=$(grep -oE 'github\.com/[^/]+/[^/]+/actions/workflows' README.md 2>/dev/null | head -1 | sed -E 's#github\.com/##; s#/actions/workflows##' || true)
repo=""; id=""
for cand in "${SHIP_REPO:-}" "$origin_repo" "$badge_repo"; do
  [ -n "$cand" ] || continue
  for _ in $(seq 6); do
    id=$(gh api "repos/$cand/actions/runs?head_sha=$sha&per_page=1" --jq '.workflow_runs[0].id // empty' 2>/dev/null || true)
    [[ "$id" =~ ^[0-9]+$ ]] || id=""   # an error body from a renamed repo's path is not a run id
    [ -n "$id" ] && break
    sleep 5
  done
  if [ -n "$id" ]; then repo=$cand; break; fi
done
[ -n "$id" ] || { echo "no CI run found for $sha"; exit 2; }

for _ in $(seq 120); do
  state=$(gh api "repos/$repo/actions/runs/$id" --jq '"\(.status) \(.conclusion // "")"')
  case "$state" in
    "completed success") echo "shipped $sha, CI green"; exit 0 ;;
    completed*) echo "CI FAILED ($state): https://github.com/$repo/actions/runs/$id"; exit 1 ;;
  esac
  sleep 10
done
echo "CI still running after 20 min: https://github.com/$repo/actions/runs/$id"
exit 2
