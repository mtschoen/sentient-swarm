// Fixed-spelling checks over the workflow files. No YAML parser is available and none may be
// added (no new dependency), so these tests read lines and substrings, never parse YAML.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workflowDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows');
const workflowNames = readdirSync(workflowDirectory).filter((name) => name.endsWith('.yml'));

function lines(name) {
  return readFileSync(join(workflowDirectory, name), 'utf8').split('\n');
}

test('every action reference is pinned by full commit SHA with a version comment', () => {
  const pinned = /^\s*(- )?uses: [A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/;
  let count = 0;
  for (const name of workflowNames) {
    for (const line of lines(name)) {
      if (!line.includes('uses:')) continue;
      count += 1;
      assert.match(line, pinned, `${name}: ${line.trim()}`);
    }
  }
  assert.ok(count > 0);
});

test('check.yml runs on every push and pull request with a read-only token', () => {
  const checkLines = lines('check.yml').map((line) => line.replace(/\r$/, ''));
  assert.ok(!checkLines.some((line) => line.includes('continue-on-error')), 'the software-GPU job is required since its first green run');
  assert.ok(checkLines.includes('on:'));
  assert.ok(checkLines.includes('  push:'));
  assert.ok(checkLines.includes('  pull_request:'));
  assert.ok(checkLines.includes('permissions:'));
  assert.ok(checkLines.includes('  contents: read'));
  assert.ok(!checkLines.some((line) => line.includes('pull_request_target')));
});

test('browser.yml never runs for pull requests and keeps the guards', () => {
  const text = readFileSync(join(workflowDirectory, 'browser.yml'), 'utf8');
  assert.ok(!text.includes('pull_request'));
  assert.ok(text.includes('persist-credentials: false'));
  assert.ok(text.includes('contents: read'));
  assert.ok(text.includes("if: github.repository_owner == 'mtschoen'"));
});

test('pages.yml has a literal name and an expression run-name', () => {
  const pagesLines = lines('pages.yml').map((line) => line.replace(/\r$/, ''));
  assert.equal(pagesLines[0], 'name: Publish Pages');
  assert.equal(pagesLines[1], 'run-name: Publish ${{ github.event.repository.name }}');
});

test('no workflow uses pull_request_target, which GitHub blocks by default in public repositories', () => {
  for (const name of workflowNames) {
    assert.ok(!lines(name).some((line) => /^\s*pull_request_target:/.test(line)), name);
  }
});

test('pages-build.yml runs pull request code with a read-only token and no write permission', () => {
  const text = readFileSync(join(workflowDirectory, 'pages-build.yml'), 'utf8');
  assert.equal(lines('pages-build.yml')[0], 'name: Build Pages');
  assert.ok(text.includes('  pull_request:'));
  assert.ok(!/(contents|pages|id-token|actions): write/.test(text));
  assert.ok(text.includes('persist-credentials: false'));
});

test('pages.yml publishes only from workflow_run of Build Pages and never checks out the run head', () => {
  const text = readFileSync(join(workflowDirectory, 'pages.yml'), 'utf8');
  assert.ok(text.includes('  workflow_run:'));
  assert.ok(text.includes('workflows: [Build Pages]'));
  assert.ok(!text.includes('head_sha }}'), 'a privileged job must not check out or run the triggering head');
  assert.ok(!text.includes('npm '), 'a privileged job must not run package scripts');
});

test('pages.yml checks the build file, the main tip for dispatch and push, and skips forks', () => {
  const text = readFileSync(join(workflowDirectory, 'pages.yml'), 'utf8');
  const productionBranch = text.indexOf("run.event === 'push' || run.event === 'workflow_dispatch'");
  const headShaCheck = text.indexOf('main.data.commit.sha !== run.head_sha');
  const dispatchHandling = text.indexOf("if (run.event === 'workflow_dispatch') {");
  assert.ok(productionBranch !== -1 && headShaCheck > productionBranch, 'push and dispatch share the main sha check');
  assert.ok(dispatchHandling > headShaCheck, 'dispatch preview handling comes after the main sha check');
  assert.ok(text.includes('pages-build\\.yml'), 'the triggering workflow file is verified');
  assert.ok(text.includes("candidate.base?.ref === 'main'"), 'the pull request is chosen from main-targeting associations');
  assert.ok(text.includes("pull.base.ref !== 'main'"));
  assert.ok(text.includes("return skip('Fork runs are never published.')"));
  assert.ok(text.includes('github.event.workflow_run.head_repository.full_name == github.repository'));
  assert.ok(text.includes('outputs.prune.push('), 'closed pull request previews are pruned on production publishes');
});

test('pages.yml falls back to the metadata number as a lookup key only, verified against the API', () => {
  const text = readFileSync(join(workflowDirectory, 'pages.yml'), 'utf8');
  const fallback = text.indexOf('candidates.length === 0 && Number.isSafeInteger(metadata.number)');
  assert.ok(fallback !== -1, 'a closed pull request needs the metadata lookup fallback');
  const verification = text.slice(fallback, text.indexOf('candidates = [named]'));
  for (const check of ['named.head.sha === run.head_sha', 'named.head.ref === run.head_branch', "named.base.ref === 'main'", 'named.head.repo?.full_name === fullName']) {
    assert.ok(verification.includes(check), check);
  }
});

test('every apt-get install refreshes the package index first on the same line', () => {
  let count = 0;
  for (const name of workflowNames) {
    for (const line of lines(name)) {
      const installAt = line.indexOf('apt-get install');
      if (installAt === -1) continue;
      count += 1;
      const updateAt = line.indexOf('apt-get update &&');
      assert.ok(updateAt !== -1 && updateAt < installAt, `${name}: ${line.trim()}`);
    }
  }
  assert.ok(count > 0);
});
