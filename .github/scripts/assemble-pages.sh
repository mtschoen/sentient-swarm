#!/usr/bin/env bash
set -euo pipefail
# Artifacts come from a run that built pull request code, so they are data only: refuse links
# that could point outside the site, and never execute anything under incoming/.
if [ -d incoming ] && [ -n "$(find incoming -type l -print -quit)" ]; then
  echo "Refusing artifact content that contains symbolic links." >&2
  exit 1
fi
# Size caps keep a runaway or hostile artifact from filling the runner or hitting the Pages
# limit (1 GB per site, per GitHub's documentation) in a way that is hard to diagnose. The site cap
# is half the Pages limit; one artifact is capped at a quarter of it. The games' real sites are a
# few megabytes at most, so both leave generous room. Overridable through the environment.
maximum_artifact_kilobytes="${PAGES_MAXIMUM_ARTIFACT_KILOBYTES:-131072}"
maximum_site_kilobytes="${PAGES_MAXIMUM_SITE_KILOBYTES:-524288}"
# A non-numeric value would make the -gt tests below error out inside if and silently disable the cap.
for value in "$maximum_artifact_kilobytes" "$maximum_site_kilobytes"; do
  if [[ ! "$value" =~ ^[0-9]+$ ]]; then
    echo "Size cap must be a whole number of kilobytes, got: $value" >&2
    exit 1
  fi
done
for artifact in incoming/site-production incoming/site-preview; do
  if [ -d "$artifact" ] && [ "$(du -sk "$artifact" | cut -f1)" -gt "$maximum_artifact_kilobytes" ]; then
    echo "$artifact exceeds ${maximum_artifact_kilobytes} KB." >&2
    exit 1
  fi
done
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
  # A cleanup run (a preview removal) before anything was ever published has nothing to remove
  # or publish: report it and tell the later steps to stop. Anything else expected a site.
  if [ "${REMOVE_PREVIEW:-}" = true ]; then
    echo "::notice::Nothing to publish: no site has been published yet, so there is no preview to remove."
    rm -rf site
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "published=false" >> "$GITHUB_OUTPUT"; fi
    exit 0
  fi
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
# Previews of pull requests that were closed without a pull_request run (for example while
# conflicted) are pruned on production publishes. The workflow derives these from stored
# directory names; the pattern still guards the removal.
# Globbing is off so a hostile-looking name can never expand to other paths.
set -f
for pruned in ${PRUNE_PREVIEW_PATHS:-}; do
  [[ "$pruned" =~ ^pr-preview/pr-[0-9]+$ ]]
  rm -rf -- "site/$pruned"
done
set +f
# A preview can never replace the root index or production revision marker.
if [ -d incoming/site-production ]; then
  cmp incoming/site-production/index.html site/index.html
  cmp incoming/site-production/deployed-version.json site/deployed-version.json
fi
if [ "$(du -sk site | cut -f1)" -gt "$maximum_site_kilobytes" ]; then
  echo "Assembled site exceeds ${maximum_site_kilobytes} KB." >&2
  exit 1
fi
touch site/.nojekyll
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "published=true" >> "$GITHUB_OUTPUT"; fi
