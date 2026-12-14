#!/usr/bin/env bash
set -euo pipefail

# Follow main's first parents to include ordinary commits and exclude changes
# made inside a topic branch, even after that branch has been merged.
if [[ "$GITHUB_REF_NAME" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
   git rev-list --first-parent origin/main | grep -Fx "$(git rev-parse HEAD)" > /dev/null; then
  echo 'publish=true' >> "$GITHUB_OUTPUT"
fi
