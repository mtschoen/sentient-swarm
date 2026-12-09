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

- `nodeVersion`: Node version for `actions/setup-node`, as a string such as `"24"`; at least major version 22, which `process.getBuiltinModule` and the `node --test` glob need.
- `outputDirectory`: the build output directory, relative and without dot segments, such as `"dist"`.
- `basePath`: how the Pages base path reaches the build. Both modes set `PAGES_BASE` (for example `/polyphase/pr-preview/pr-4/`) in the environment. `"environment"` runs the build script as is, for a Vite config that reads `PAGES_BASE`. `"argument"` also appends `-- --base=$PAGES_BASE`, for a Vite build whose config has a fixed base. npm adds that argument to the end of the build script's command line, so the script must end in the `vite build` command (for example `tsc --noEmit && vite build`).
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

The `template-drift` job runs `node .github/scripts/web-game-template.mjs check`. It reads the canonical manifest through the GitHub contents API (raw.githubusercontent.com is a CDN that can serve a file for about five minutes after a push), then compares every listed file, ignoring CRLF line endings, and prints a `git diff` per differing file that turns the local copy into the canonical one. The canonical repository (`mtschoen/sentient-swarm`, branch `main`) is a constant in the script, not a manifest value, and a manifest naming anything else fails; in the canonical repository itself the job passes without comparing.

Warn or fail:

- On a pull request, each differing file is compared with the same file at the pull request's base commit. If the pull request changed it (including deleting it, or adding it with other content), the job fails: shared files are edited in sentient-swarm, not in a game repository. If the pull request left it alone, the repository is just behind the template: the job passes with a warning annotation, "Template update available", naming the sync command. A file the canonical manifest added that the repository never had is also a warning.
- On a push, every difference is a warning; the pull request gate already ran.

The drift check is advisory. It runs the pull request's own copy of the script, so a pull request could edit it; merge review is the real gate. Publishing is unaffected either way, because `pages.yml` always runs from the default branch.

To change the pipeline: edit the shared files in sentient-swarm, merge, then bring each game repository up to date in a branch with one command, run from that repository's root:

```sh
node .github/scripts/web-game-template.mjs sync
```

That fetches the canonical files from GitHub, retrying server and network errors (set `GITHUB_TOKEN` for a higher rate limit). For a first rollout, or to copy from a local checkout of sentient-swarm, run it from the sentient-swarm checkout instead. `--from <directory>` reads that directory's working tree as checked out, uncommitted edits included, so check out an up-to-date `main` first:

```sh
node .github/scripts/web-game-template.mjs sync --from . ../polyphase
```

Then add or check `.github/web-game.json`, delete files the manifest no longer lists (sync never deletes), and open a pull request. Between the canonical merge and the sync merge, that repository's runs carry the "Template update available" warning.

A template pull request in sentient-swarm runs only against sentient-swarm (plain JavaScript, `basePath` `environment`). It is not exercised against the TypeScript repositories until they sync, so a sync pull request there is where a template change first meets `tsc`, ESLint, Prettier, Vitest and the `argument` base path mode.

## Post-merge smoke test

After a change to the shared files merges in a repository:

1. The push to `main` runs Web game (all three jobs green), and Build Pages, which then triggers Publish Pages; production serves the new `deployed-version.json` revision.
2. Open a same-repository pull request: Build Pages builds the preview, Publish Pages publishes `pr-preview/pr-<number>/`, and the preview loads with working assets (the base path is right).
3. Close it: Publish Pages removes the preview directory and keeps production.
4. Run Build Pages by `workflow_dispatch` with a branch name, then again with Remove checked: the branch preview appears, then disappears.
5. In a game repository, open a pull request that changes one byte of a shared file: `template-drift` fails with the diff. Revert the byte and it passes; if the repository is behind the template, it passes with the "Template update available" warning.
