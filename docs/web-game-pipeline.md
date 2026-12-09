# Web game pipeline

The CI and GitHub Pages pipeline shared by the web game repositories (sentient-swarm, polyphase, raptor-bullet-hell, breakout). The shared files are byte-identical in every repository; everything repository-specific lives in `.github/web-game.json`. The canonical copy is the default branch of the repository named in `.github/web-game-template.json` (sentient-swarm). This file is itself shared, so edit it there.

## Files

- `.github/web-game-template.json`: the manifest. It names the canonical repository and branch and lists every shared file, itself included.
- `.github/workflows/web-game.yml` (Web game): CI on every push and pull request. Job `test` installs, runs the pipeline tests (`node --test ".github/tests/*.node-test.mjs"`), then the configured test, lint, format check, coverage and build scripts. Job `pages-assembly` runs `.github/tests/pages_assembly_test.py` with real rsync. Job `template-drift` runs the drift check.
- `.github/workflows/pages-build.yml` (Build Pages): the unprivileged half of Pages publishing.
- `.github/workflows/pages.yml` (Publish Pages): the privileged half.
- `.github/scripts/assemble-pages.sh`: merges the incoming builds into the stored site.
- `.github/scripts/preview-path.cjs`: preview locations, shared by both halves so they always agree.
- `.github/scripts/web-game-config.mjs`: validates `.github/web-game.json` and prints it as step outputs.
- `.github/scripts/web-game-template.mjs`: the drift check and the sync command.
- `.github/tests/`: tests for all of the above, runnable with plain `node --test` and `python3`. The `.node-test.mjs` suffix keeps Vitest's default `*.test.*` pattern from collecting these node:test files in the TypeScript repositories.

Not shared: `.github/web-game.json`, and any repository-specific workflow (sentient-swarm keeps its software-GPU job in `check.yml` and its self-hosted GPU suite in `browser.yml`).

## Configuration

`.github/web-game.json` holds exactly these keys; an unknown key fails the run, so a typo cannot silently switch a step off.

- `nodeVersion`: Node version for `actions/setup-node`, as a string such as `"24"`.
- `outputDirectory`: the build output directory, relative and without dot segments, such as `"dist"`.
- `basePath`: how the Pages base path reaches the build. Both modes set `PAGES_BASE` (for example `/polyphase/pr-preview/pr-4/`) in the environment. `"environment"` runs the build script as is, for a Vite config that reads `PAGES_BASE`. `"argument"` also appends `-- --base=$PAGES_BASE`, for a Vite build whose config has a fixed base.
- `scripts`: npm script names, never shell commands. `build` and `test` are required; `coverage`, `lint` and `formatCheck` are optional, and `null` or an absent key skips the step.

Values in use:

- sentient-swarm: `{"nodeVersion": "24", "outputDirectory": "dist", "basePath": "environment", "scripts": {"build": "build", "test": "test", "coverage": "coverage", "lint": null, "formatCheck": null}}`
- polyphase, raptor-bullet-hell, breakout: `{"nodeVersion": "24", "outputDirectory": "dist", "basePath": "argument", "scripts": {"build": "build", "test": "test", "coverage": "coverage", "lint": "lint", "formatCheck": "format:check"}}`

## Security model

- Pull request code runs only in unprivileged jobs: `web-game.yml` and `pages-build.yml`, with a read-only token, `persist-credentials: false` and no cache. They read `.github/web-game.json` from the pull request, which is acceptable because those jobs run the pull request's code anyway.
- `pages.yml` is a `workflow_run` workflow, so GitHub always runs its default-branch copy. It never runs package scripts and reads nothing from `.github/web-game.json`. It verifies that the triggering run came from `.github/workflows/pages-build.yml` in this repository, rejects forks, re-derives the pull request, revision and preview path from the event and the API (the uploaded metadata is only an untrusted lookup key), publishes production only when `main` still points at the built commit, and prunes previews of closed pull requests.
- `assemble-pages.sh` treats the artifacts as data: it refuses symbolic links, caps artifact and site sizes, validates every preview path against a fixed pattern and never executes build output.
- Configuration values reach shell steps only through `env` entries, never by expression interpolation (a shared test enforces this), and the config reader's patterns keep a value from injecting shell syntax or extra output lines.
- No workflow uses `pull_request_target`, and every action is pinned by commit SHA (both enforced by `.github/tests/workflows.node-test.mjs`).

## Drift check and sync

The `template-drift` job runs `node .github/scripts/web-game-template.mjs check`. It reads the canonical manifest through the GitHub contents API (raw.githubusercontent.com is a CDN that can serve a file for about five minutes after a push), then compares every listed file, ignoring CRLF line endings. Any missing or different file fails the job with a `git diff` that turns the local copy into the canonical one. In the canonical repository the job passes without comparing.

To change the pipeline: edit the shared files in sentient-swarm, merge, then bring each game repository up to date in a branch with one command, run from that repository's root:

```sh
node .github/scripts/web-game-template.mjs sync
```

That fetches the canonical files from GitHub (set `GITHUB_TOKEN` for a higher rate limit). For a first rollout, or to copy from a local checkout of sentient-swarm's `main`, run it from the sentient-swarm checkout instead:

```sh
node .github/scripts/web-game-template.mjs sync --from . ../polyphase
```

Then add or check `.github/web-game.json`, delete files the manifest no longer lists (sync never deletes), and open a pull request. Between the canonical merge and the sync merge, that repository's other pull requests fail `template-drift`, which is the signal to sync.

## Post-merge smoke test

After a change to the shared files merges in a repository:

1. The push to `main` runs Web game (all three jobs green), and Build Pages, which then triggers Publish Pages; production serves the new `deployed-version.json` revision.
2. Open a same-repository pull request: Build Pages builds the preview, Publish Pages publishes `pr-preview/pr-<number>/`, and the preview loads with working assets (the base path is right).
3. Close it: Publish Pages removes the preview directory and keeps production.
4. Run Build Pages by `workflow_dispatch` with a branch name, then again with Remove checked: the branch preview appears, then disappears.
5. In a game repository, change one byte of a shared file in a branch: `template-drift` fails with the diff; revert it and the job passes.
