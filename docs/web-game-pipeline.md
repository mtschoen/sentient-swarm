# Web game pipeline

The CI and GitHub Pages pipeline shared by the web game repositories (sentient-swarm, polyphase, raptor-bullet-hell, breakout). The shared files are byte-identical in every repository; everything repository-specific lives in `.github/web-game.json`. The canonical copy is the default branch of sentient-swarm (named in `.github/web-game-template.json`). This file is itself shared, so edit it there.

## Two forges

Each game lives on two forges: the owner's Gitea, the canonical home where pull requests go and `main` is merged, and GitHub, which serves the game on GitHub Pages and also accepts pull requests.

- Gitea runs only `.gitea/workflows/`. Once that directory exists Gitea ignores `.github/workflows/` entirely, so it never runs the Pages workflows (they need `workflow_run`, the Pages actions and the `github-pages` environment, which Gitea lacks). `.gitea/workflows/web-game.yml` runs the same `test`, `pages-assembly` and `template-drift` jobs as GitHub on pushes to `main` and on pull requests; a shared test fails if its jobs differ from the GitHub copy by a single byte.
- GitHub runs `.github/workflows/`: CI on every push and pull request, and Pages publishing.
- `.gitea/workflows/github-sync.yml` (GitHub sync) refreshes GitHub once a day: it pushes Gitea `main` to GitHub `main` as a plain fast-forward. The push to GitHub `main` then runs Build Pages and Publish Pages there, so the published site follows Gitea `main` within a day.
- A pull request opened directly on GitHub gets the full GitHub CI and a Pages preview. Merging it on GitHub moves GitHub `main` ahead of Gitea, and the next sync then fails (see below) until those commits are brought into Gitea `main`, for example by pulling GitHub `main` into a branch and merging that on Gitea.

## Files

- `.github/web-game-template.json`: the manifest. It names the canonical repository and branch and lists every shared file, itself included.
- `.github/workflows/web-game.yml` (Web game): GitHub CI on every push and pull request. Job `test` installs, runs the pipeline tests (`node --test ".github/tests/*.node-test.mjs"`), then the configured test, lint, format check, coverage and build scripts. Job `pages-assembly` runs `.github/tests/pages_assembly_test.py` with real rsync. Job `template-drift` runs the drift check.
- `.github/workflows/pages-build.yml` (Build Pages): the unprivileged half of Pages publishing.
- `.github/workflows/pages.yml` (Publish Pages): the privileged half.
- `.gitea/workflows/web-game.yml` (Web game): the Gitea copy of the CI jobs, on pushes to `main` and pull requests.
- `.gitea/workflows/github-sync.yml` (GitHub sync): the daily fast-forward of GitHub `main`.
- `.github/scripts/assemble-pages.sh`: merges the incoming builds into the stored site.
- `.github/scripts/preview-path.cjs`: preview locations, shared by both halves so they always agree.
- `.github/scripts/web-game-config.mjs`: validates `.github/web-game.json` and prints it as step outputs.
- `.github/scripts/web-game-template.mjs`: the drift check and the sync command.
- `.github/tests/`: tests for all of the above, runnable with plain `node --test` and `python3`. The `.node-test.mjs` suffix keeps Vitest's default `*.test.*` pattern from collecting these node:test files in the TypeScript repositories.

Not shared: `.github/web-game.json`, and any repository-specific workflow (sentient-swarm keeps its software-GPU job in `check.yml`, with a Gitea copy in `.gitea/workflows/check.yml`, and its self-hosted GPU suite in `browser.yml`, GitHub only). A repository-specific workflow that should also run on Gitea needs its own copy in `.gitea/workflows/`.

## GitHub sync

GitHub sync runs daily at 09:23 UTC and on manual dispatch, from the default branch only. It runs `git push https://github.com/<repository>.git <main revision>:refs/heads/main`: no force, no mirror, no prune, `main` only, so GitHub-only branches and `gh-pages` are never touched. If GitHub `main` has commits Gitea `main` lacks, GitHub refuses the fast-forward and the run fails with an error; nothing is overwritten.

Configuration, per repository on Gitea:

- Variable `SYNC_GITHUB_REPOSITORY`: the GitHub repository as `owner/name`.
- Secret `SYNC_GITHUB_TOKEN`: a fine-grained GitHub personal access token limited to that one repository, with Contents read and write. HTTPS rather than an SSH deploy key, because the push has to work through the runner's web proxy.

Without the secret the run ends successfully with a notice that sync is not configured, and pushes nothing. (Gitea rejects secret and variable names that start with `GITHUB_` or `GITEA_`.)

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

- Pull request code runs only in unprivileged jobs: both forges' `web-game.yml` and GitHub's `pages-build.yml`, with a read-only token, `persist-credentials: false` and no cache. GitHub sync never runs pull request code: it runs only on schedule or dispatch, from the default branch. They read `.github/web-game.json` from the pull request, which is acceptable because those jobs run the pull request's code anyway.
- `pages.yml` is a `workflow_run` workflow, so GitHub always runs its default-branch copy. It never runs package scripts and reads nothing from `.github/web-game.json`. It verifies that the triggering run came from `.github/workflows/pages-build.yml` in this repository, rejects forks, re-derives the pull request, revision and preview path from the event and the API (the uploaded metadata is only an untrusted lookup key), publishes production only when `main` still points at the built commit, and prunes previews of closed pull requests.
- `assemble-pages.sh` treats the artifacts as data: it refuses symbolic links, caps artifact and site sizes, validates every preview path against a fixed pattern and never executes build output.
- Configuration values reach shell steps only through `env` entries, never by expression interpolation (a shared test enforces this), and the config reader's patterns keep a value from injecting shell syntax or extra output lines.
- No workflow uses `pull_request_target`, and every action in either directory is pinned by commit SHA (both enforced by `.github/tests/workflows.node-test.mjs`).

## Drift check and sync

The `template-drift` job runs `node .github/scripts/web-game-template.mjs check`. It reads the canonical manifest from the forge the job runs on, then compares every listed file, ignoring CRLF line endings, and prints a `git diff` per differing file that turns the local copy into the canonical one. In the canonical repository itself the job passes without comparing.

Which canonical copy: the script takes the forge's API from `GITHUB_API_URL`, which both forges set. On GitHub (and outside CI) the canonical repository is `mtschoen/sentient-swarm`, branch `main`, a constant in the script, read through the contents API (raw.githubusercontent.com is a CDN that can serve a file for about five minutes after a push). On Gitea it is `sentient-swarm` under the owner of the repository being checked, read anonymously through Gitea's raw file endpoint (the job token only reaches the job's own repository; the template repository is public). The manifest's canonical repository and branch must match the GitHub constant, and a manifest naming anything else fails.

Warn or fail:

- On a pull request, each differing file is compared with the same file at the pull request's base commit. If the pull request changed it (including deleting it, or adding it with other content), the job fails: shared files are edited in sentient-swarm, not in a game repository. If the pull request left it alone, the repository is just behind the template: the job passes with a warning annotation, "Template update available", naming the sync command. A file the canonical manifest added that the repository never had is also a warning.
- On a push, every difference is a warning; the pull request gate already ran.

The drift check is advisory. It runs the pull request's own copy of the script, so a pull request could edit it; merge review is the real gate. Publishing is unaffected either way, because `pages.yml` always runs from the default branch.

To change the pipeline: edit the shared files in sentient-swarm, merge, then bring each game repository up to date in a branch with one command, run from that repository's root:

```sh
node .github/scripts/web-game-template.mjs sync
```

That fetches the canonical files from GitHub, retrying server and network errors (set `GITHUB_TOKEN` for a higher rate limit). Shared files under `.gitea/` are copied the same way. For a first rollout, or to copy from a local checkout of sentient-swarm, run it from the sentient-swarm checkout instead. `--from <directory>` reads that directory's working tree as checked out, uncommitted edits included, so check out an up-to-date `main` first:

```sh
node .github/scripts/web-game-template.mjs sync --from . ../polyphase
```

Then add or check `.github/web-game.json`, delete files the manifest no longer lists (sync never deletes), and open a pull request. Between the canonical merge and the sync merge, that repository's runs carry the "Template update available" warning.

A template pull request in sentient-swarm runs only against sentient-swarm (plain JavaScript, `basePath` `environment`). It is not exercised against the TypeScript repositories until they sync, so a sync pull request there is where a template change first meets `tsc`, ESLint, Prettier, Vitest and the `argument` base path mode.

## Post-merge smoke test

After a change to the shared files merges in a repository:

1. The merge to Gitea `main` runs Web game there (all three jobs green). The next GitHub sync (or a dispatch of it) fast-forwards GitHub `main`, which runs Web game, and Build Pages, which then triggers Publish Pages; production serves the new `deployed-version.json` revision.
2. Open a same-repository pull request on GitHub: Build Pages builds the preview, Publish Pages publishes `pr-preview/pr-<number>/`, and the preview loads with working assets (the base path is right).
3. Close it: Publish Pages removes the preview directory and keeps production. In a repository that has never published, that cleanup run ends green with "Nothing to publish" and deploys nothing.
4. Run Build Pages by `workflow_dispatch` with a branch name, then again with Remove checked: the branch preview appears, then disappears.
5. In a game repository, open a pull request (on either forge) that changes one byte of a shared file: `template-drift` fails with the diff. Revert the byte and it passes; if the repository is behind the template, it passes with the "Template update available" warning.
