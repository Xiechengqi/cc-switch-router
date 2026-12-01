#!/usr/bin/env bash
# Clone or update the agent CLI sources that Model Hub agent detection is
# derived from. See docs/model-hub-agent-routing-plan.md and AGENTS.md.
#
# Each repository lands in clients/<name> as a shallow, blob-filtered mirror of
# its default branch. The mirrors are read-only reference material: this script
# never builds, installs or runs anything from them, and it refuses to update a
# mirror that has local edits to tracked files.
#
# Usage:
#   scripts/clients/sync-client-sources.sh            # sync every client
#   scripts/clients/sync-client-sources.sh codex agy  # sync only these
#   scripts/clients/sync-client-sources.sh --list     # print the manifest
#
# Environment:
#   TOKENSWITCH_CLIENTS_DIR          target directory (default: <repo>/clients)
#   TOKENSWITCH_CLIENTS_MIN_FREE_MB  free space required before each repo (default 768)
#   TOKENSWITCH_CLIENTS_GIT_TIMEOUT  seconds allowed per git network call (default 900)

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly CLIENTS_DIR="${TOKENSWITCH_CLIENTS_DIR:-$REPO_ROOT/clients}"
readonly MIN_FREE_MB="${TOKENSWITCH_CLIENTS_MIN_FREE_MB:-768}"
readonly GIT_TIMEOUT="${TOKENSWITCH_CLIENTS_GIT_TIMEOUT:-900}"
readonly STATE_FILE="$CLIENTS_DIR/SOURCES.tsv"

# name | repository | sparse paths (space separated, empty = whole tree) | what it holds
readonly MANIFEST=(
  "grok|https://github.com/xai-org/grok-build.git||Grok Build source"
  "claude-code|https://github.com/anthropics/claude-code.git||Claude Code public repo (changelog, plugins, docs); the CLI itself ships as a closed bundle"
  "codex|https://github.com/openai/codex.git|codex-rs|Codex CLI source (Rust workspace only)"
  "agy|https://github.com/google-antigravity/antigravity-cli.git||Antigravity CLI release repository; no source code"
  "opencode|https://github.com/anomalyco/opencode.git|packages/core packages/ai packages/cli|OpenCode source (core, ai and cli packages only)"
  "pi|https://github.com/earendil-works/pi.git|packages/ai packages/coding-agent|pi source (ai and coding-agent packages only)"
)

export GIT_TERMINAL_PROMPT=0

log() { printf '[sync-clients] %s\n' "$*"; }
fail() { printf '[sync-clients] error: %s\n' "$*" >&2; exit 1; }

for command_name in git df awk flock timeout date; do
  command -v "$command_name" >/dev/null 2>&1 || fail "required command is unavailable: $command_name"
done

print_manifest() {
  local entry name url sparse note
  for entry in "${MANIFEST[@]}"; do
    IFS='|' read -r name url sparse note <<<"$entry"
    printf '%-12s %-58s %s\n' "$name" "$url" "$note"
  done
}

free_mb() { df -Pm "$1" | awk 'NR == 2 { print $4 }'; }

require_free_space() {
  local available
  available="$(free_mb "$CLIENTS_DIR")"
  if (( available < MIN_FREE_MB )); then
    fail "only ${available} MiB free on $(df -P "$CLIENTS_DIR" | awk 'NR == 2 { print $6 }'), need ${MIN_FREE_MB} MiB before syncing $1; free stale caches first"
  fi
}

net_git() { timeout "$GIT_TIMEOUT" git "$@"; }

latest_tag() {
  # Highest stable release tag (`1.2.3`, `v1.2.3`, `rust-v1.2.3`) on the
  # remote, empty when the repo has none. Test and pre-release tags such as
  # `winget-test-rust-v0.1.0-alpha.9` would otherwise sort first.
  net_git ls-remote --tags --refs --sort=-v:refname "$1" 2>/dev/null \
    | awk '{ sub("refs/tags/", "", $2) } $2 ~ /^(rust-)?v?[0-9]+(\.[0-9]+)+$/ { print $2; exit }' || true
}

sync_one() {
  local name="$1" url="$2" sparse="$3"
  local dir="$CLIENTS_DIR/$name" before="" after branch

  require_free_space "$name"
  if [[ -d "$dir/.git" ]]; then
    local remote
    remote="$(git -C "$dir" remote get-url origin)"
    [[ "$remote" == "$url" ]] || fail "$dir tracks $remote, expected $url; move it aside by hand"
    if [[ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]]; then
      fail "$dir has local edits to tracked files; the mirror is read-only, inspect and discard them by hand"
    fi
    before="$(git -C "$dir" rev-parse HEAD)"
    branch="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
    log "$name: fetching $branch"
    net_git -C "$dir" fetch --quiet --depth 1 --filter=blob:none origin "$branch"
    git -C "$dir" reset --quiet --hard FETCH_HEAD
    # Keep the checkout in step with the manifest when its sparse paths change.
    if [[ -n "$sparse" ]]; then
      # shellcheck disable=SC2086 # sparse holds a space separated path list
      net_git -C "$dir" sparse-checkout set $sparse
    elif [[ "$(git -C "$dir" config --bool core.sparseCheckout || true)" == "true" ]]; then
      net_git -C "$dir" sparse-checkout disable
    fi
  elif [[ -e "$dir" ]]; then
    fail "$dir exists but is not a git checkout; move it aside by hand"
  else
    log "$name: cloning $url"
    local clone_args=(clone --quiet --depth 1 --single-branch --filter=blob:none)
    [[ -n "$sparse" ]] && clone_args+=(--sparse)
    net_git "${clone_args[@]}" "$url" "$dir"
    if [[ -n "$sparse" ]]; then
      # shellcheck disable=SC2086 # sparse holds a space separated path list
      net_git -C "$dir" sparse-checkout set $sparse
    fi
    branch="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
  fi

  after="$(git -C "$dir" rev-parse HEAD)"
  if [[ -n "$before" && "$before" != "$after" ]]; then
    # Shallow refetches keep the superseded commit until gc; drop it so the
    # mirrors do not grow on a host that runs short of disk.
    git -C "$dir" reflog expire --expire=now --all
    git -C "$dir" gc --quiet --prune=now
  fi

  local committed tag synced status
  committed="$(git -C "$dir" log -1 --format=%cI)"
  tag="$(latest_tag "$url")"
  synced="$(date --utc '+%Y-%m-%dT%H:%M:%SZ')"
  if [[ -z "$before" ]]; then status="cloned"
  elif [[ "$before" == "$after" ]]; then status="unchanged"
  else status="updated from ${before:0:12}"; fi
  log "$name: ${after:0:12} ($committed) latest tag ${tag:--} - $status"

  local tmp="$STATE_FILE.tmp.$$"
  {
    printf 'name\trepository\tbranch\tcommit\tcommitted_at\tlatest_tag\tsynced_at\n'
    [[ -f "$STATE_FILE" ]] && awk -F'\t' -v n="$name" 'NR > 1 && $1 != n' "$STATE_FILE"
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$url" "$branch" "$after" "$committed" "${tag:--}" "$synced"
  } >"$tmp"
  mv "$tmp" "$STATE_FILE"
}

main() {
  if [[ "${1:-}" == "--list" ]]; then print_manifest; return; fi
  if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    return
  fi

  mkdir -p "$CLIENTS_DIR"
  exec 9>"$CLIENTS_DIR/.sync.lock"
  flock --nonblock 9 || fail "another sync is already running"

  local wanted=("$@") entry name url sparse note matched=0 failed=0
  for entry in "${MANIFEST[@]}"; do
    IFS='|' read -r name url sparse note <<<"$entry"
    if (( ${#wanted[@]} )); then
      local hit=0 w
      for w in "${wanted[@]}"; do [[ "$w" == "$name" ]] && hit=1; done
      (( hit )) || continue
    fi
    matched=$((matched + 1))
    # A failing repo must not stop the others; report it and exit non-zero.
    # The subshell runs outside any `if`/`||` so errexit stays active in it:
    # a failed fetch must never fall through to `reset --hard FETCH_HEAD`.
    local rc
    set +e
    (set -e; sync_one "$name" "$url" "$sparse")
    rc=$?
    set -e
    (( rc == 0 )) || failed=$((failed + 1))
  done
  (( matched )) || fail "no client named: ${wanted[*]} (see --list)"
  log "mirrors in $CLIENTS_DIR, $(free_mb "$CLIENTS_DIR") MiB free"
  (( failed == 0 )) || fail "$failed client(s) failed to sync"
}

main "$@"
