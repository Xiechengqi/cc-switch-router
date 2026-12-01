#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?missing repository}"
: "${GITHUB_SHA:?missing commit}"
: "${ROUTER_RELEASE_VERSION:?missing version}"
[[ $GITHUB_REPOSITORY =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
asset=tokenswitch-router-linux-amd64
test -s "release-files/$asset"

# Publication has its own non-cancelling concurrency group. Check freshness
# inside that group, not before waiting for it. API/network failures fail closed.
current_sha=$(git ls-remote --exit-code origin refs/heads/master | cut -f1)
if [[ $current_sha != "$GITHUB_SHA" ]]; then
  echo "Skipping superseded commit $GITHUB_SHA; master is $current_sha."
  exit 0
fi

# Create the tag only if missing. Do not move an existing tag or update public
# release metadata until the new asset upload has succeeded.
if ! gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/latest" --silent; then
  gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs" \
    -f ref=refs/tags/latest -f "sha=$GITHUB_SHA" --silent
fi

notes=$(printf '## Latest automated build\n\nVersion: v%s\nCommit: %s\nBranch: master\n\n### Assets\n\n- Ubuntu AMD64 binary: `tokenswitch-router-linux-amd64`\n\n### Quick download\n\n```bash\nwget https://github.com/%s/releases/download/latest/tokenswitch-router-linux-amd64 -O /usr/local/bin/tokenswitch-router && chmod +x /usr/local/bin/tokenswitch-router\n```\n' "$ROUTER_RELEASE_VERSION" "$GITHUB_SHA" "$GITHUB_REPOSITORY")
title="Latest Build (v$ROUTER_RELEASE_VERSION)"
if ! gh release view latest --repo "$GITHUB_REPOSITORY" >/dev/null; then
  gh release create latest --repo "$GITHUB_REPOSITORY" --verify-tag --draft --title "$title" --notes "$notes"
fi
# GitHub's --clobber replaces a same-named asset non-atomically. Keep the release
# itself in place; a failed upload must fail CI and must not claim new metadata.
gh release upload latest "release-files/$asset" --repo "$GITHUB_REPOSITORY" --clobber
gh api --method PATCH "repos/$GITHUB_REPOSITORY/git/refs/tags/latest" \
  -f "sha=$GITHUB_SHA" -F force=true --silent

# A gateway error can arrive after GitHub has applied the edit. Repeating the
# same metadata is safe, while replaying --clobber would replace the asset again.
max_attempts=4
for ((attempt = 1; attempt <= max_attempts; attempt++)); do
  if output=$(gh release edit latest --repo "$GITHUB_REPOSITORY" --draft=false --title "$title" --notes "$notes" --latest 2>&1); then
    printf '%s\n' "$output"
    break
  else
    status=$?
  fi
  printf '%s\n' "$output" >&2
  if (( attempt == max_attempts )) || [[ ! $output =~ HTTP[[:space:]]+(500|502|503|504)([^[:digit:]]|$) ]]; then
    exit "$status"
  fi
  delay=$((2 ** attempt))
  echo "Retrying release edit in ${delay}s (attempt $((attempt + 1))/$max_attempts)." >&2
  sleep "$delay"
done

# --clobber only replaces an asset with the same name, so a renamed or retired
# asset would stay downloadable from latest forever. Once the new build is
# published, remove every asset this build did not upload.
release_assets=$(gh release view latest --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')
while IFS= read -r stale; do
  [[ -z $stale || $stale == "$asset" ]] && continue
  gh release delete-asset latest "$stale" --repo "$GITHUB_REPOSITORY" --yes
done <<<"$release_assets"
