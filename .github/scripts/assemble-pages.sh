#!/usr/bin/env bash
set -euo pipefail
# Artifacts come from a run that built pull request code, so they are data only: refuse links
# that could point outside the site, and never execute anything under incoming/.
if [ -d incoming ] && [ -n "$(find incoming -type l -print -quit)" ]; then
  echo "Refusing artifact content that contains symbolic links." >&2
  exit 1
fi
mkdir site
if [ -d stored-site ]; then
  rsync -a --exclude='.git' stored-site/ site/
fi
# A pull request run ships no production build, so production is replaced only when one arrived;
# otherwise the previously published production site must exist to be retained.
if [ -d incoming/site-production ]; then
  # Replace production while retaining every other preview.
  # Git checkout and downloaded artifacts can give different contents identical metadata.
  rsync -a --checksum --delete --exclude='pr-preview' --exclude='branch-preview' incoming/site-production/ site/
elif [ ! -f site/index.html ]; then
  echo "No production build arrived and no published site exists to retain." >&2
  exit 1
fi
if [ -n "$PREVIEW_PATH" ]; then
  [[ "$PREVIEW_PATH" =~ ^(pr-preview/pr-[0-9]+|branch-preview/[a-zA-Z0-9-]+)$ ]]
  if [ "$REMOVE_PREVIEW" = true ]; then
    rm -rf -- "site/$PREVIEW_PATH"
  else
    mkdir -p "site/$PREVIEW_PATH"
    rsync -a --checksum --delete incoming/site-preview/ "site/$PREVIEW_PATH/"
  fi
fi
# A preview can never replace the root index or production revision marker.
if [ -d incoming/site-production ]; then
  cmp incoming/site-production/index.html site/index.html
  cmp incoming/site-production/deployed-version.json site/deployed-version.json
fi
touch site/.nojekyll
