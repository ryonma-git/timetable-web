#!/usr/bin/env bash
set -euo pipefail
repo_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$repo_dir"
# Keep the normal build/catalog untouched. This static artifact has no publisher
# source data, private/test originals, or Node server runtime.
VITE_DISTRIBUTION=guest pnpm exec vite build --outDir "$repo_dir/dist/guest"
node scripts/verify-release.mjs dist/guest
