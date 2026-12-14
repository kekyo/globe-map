#!/usr/bin/env bash
set -euo pipefail

# A tag on a topic branch is eligible once its commit is part of main's history.
if [[ "$GITHUB_REF" == refs/tags/* ]] &&
   git show-ref --verify --quiet refs/remotes/origin/main &&
   git merge-base --is-ancestor HEAD origin/main; then
  echo 'publish=true' >> "$GITHUB_OUTPUT"
else
  echo 'publish=false' >> "$GITHUB_OUTPUT"
fi
