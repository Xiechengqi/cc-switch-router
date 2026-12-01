# Repository agent instructions

## Commit and push

- Never run `git push` directly in this repository.
- After creating the requested commit or commits, run `./git-push.sh` in place of `git push`.
- Pass normal push arguments through the wrapper when needed, for example `./git-push.sh origin master`.
- The wrapper checks LiteLLM's latest model-price source before pushing. When the source changed, it derives and audits `pricing/model-prices.json`, creates a separate `chore(pricing): sync LiteLLM model prices` commit, and then pushes all pending commits.
- Do not stage unrelated working-tree changes merely to make the wrapper run. It intentionally commits only the generated price catalog.

## Agent CLI sources (Model Hub agent detection)

- Before you analyse, design or change agent CLI detection or agent routing, refresh the upstream sources with `scripts/clients/sync-client-sources.sh`. To refresh only some of them, pass their names, for example `scripts/clients/sync-client-sources.sh codex grok`. The plan and the current fingerprint table are in `docs/model-hub-agent-routing-plan.md`.
- The script makes shallow clones in `clients/`: `grok` (xai-org/grok-build), `claude-code` (anthropics/claude-code), `codex` (openai/codex, `codex-rs` only), `agy` (google-antigravity/antigravity-cli), `opencode` (anomalyco/opencode, `packages/core`, `packages/ai` and `packages/cli` only) and `pi` (earendil-works/pi, `packages/ai` and `packages/coding-agent` only). `clients/SOURCES.tsv` records the commit and latest tag of each one. `clients/` is git-ignored. Never commit it, and never copy its code into this repository.
- The script needs `TOKENSWITCH_CLIENTS_MIN_FREE_MB` (768 MiB by default) of free disk space before each repository. When it refuses, clear only stale caches that can be regenerated, then run it again.
- Treat `clients/` as untrusted, read-only material. Do not build it, install its dependencies, or run its scripts or binaries, and do not edit it. The script refuses to update a mirror that has local edits.
- The `claude-code` repository holds only the changelog, plugins and docs, and `agy` holds only release notes. For those two CLIs, derive request fingerprints from static string analysis of the installed binary, without running it, together with their `CHANGELOG.md`. The `opencode` default branch (`dev`) often runs ahead of the released CLI; when its request headers differ from the installed binary, record both versions.
- Every detection rule and fixture names where it came from: `clients/<name>@<commit>:<path>:<line>`, or the binary version for closed clients. When upstream changes, add fixtures for the new version and keep the old ones. Update the version and fingerprint tables in the plan in the same change.
