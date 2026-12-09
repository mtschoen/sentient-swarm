// Fixed-spelling checks over the workflow files, shared by every web game repository. No YAML
// parser is available to plain `node --test` and none may be added, so these tests read lines and
// substrings, never parse YAML. Repository-specific workflows get their own tests in each repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workflowDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows');
const workflowNames = readdirSync(workflowDirectory).filter((name) => name.endsWith('.yml'));
const sharedWorkflowNames = ['web-game.yml', 'pages-build.yml', 'pages.yml'];

function read(name) {
  return readFileSync(join(workflowDirectory, name), 'utf8').replace(/\r\n/g, '\n');
}

function lines(name) {
  return read(name).split('\n');
}

// The body lines of every `run:` and github-script `script:` block scalar: lines indented deeper
// than the key.
function runBlockLines(name) {
  const found = [];
  let runIndent = -1;
  for (const line of lines(name)) {
    const indent = line.length - line.trimStart().length;
    if (runIndent >= 0 && (line.trim() === '' || indent > runIndent)) {
      found.push(line);
      continue;
    }
    runIndent = -1;
    const match = /^(\s*)(- )?(run|script): [|>]-?$/.exec(line);
    if (match) runIndent = match[1].length + (match[2] ? 2 : 0);
  }
  return found;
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

test('no workflow uses pull_request_target, which GitHub blocks by default in public repositories', () => {
  for (const name of workflowNames) {
    assert.ok(!lines(name).some((line) => /^\s*pull_request_target:/.test(line)), name);
  }
});

test('shared workflows pass expressions to shell and script steps only through env entries', () => {
  for (const name of sharedWorkflowNames) {
    for (const line of lines(name)) {
      assert.ok(!/^\s*(- )?run: .*\$\{\{/.test(line), `${name}: ${line.trim()}`);
    }
    const blockLines = runBlockLines(name);
    assert.ok(blockLines.length > 0 || name === 'web-game.yml', `${name} has run blocks to scan`);
    for (const line of blockLines) {
      assert.ok(!line.includes('${{'), `${name}: ${line.trim()}`);
    }
  }
});

test('web-game.yml runs on every push and pull request with a read-only token', () => {
  const workflowLines = lines('web-game.yml');
  const text = read('web-game.yml');
  assert.equal(workflowLines[0], 'name: Web game');
  for (const expected of [
    'on:',
    '  push:',
    '  pull_request:',
    'permissions:',
    '  contents: read',
  ]) {
    assert.ok(workflowLines.includes(expected), expected);
  }
  assert.ok(!/(contents|pages|id-token|actions|pull-requests): write/.test(text));
  assert.ok(!text.includes('persist-credentials: true'));
  assert.equal(
    text.split('persist-credentials: false').length - 1,
    3,
    'every job checks out without credentials',
  );
  assert.ok(
    text.includes('node --test ".github/tests/*.node-test.mjs"'),
    'the shared pipeline tests run',
  );
  assert.ok(
    text.includes('python3 .github/tests/pages_assembly_test.py'),
    'the assembly tests run',
  );
  assert.ok(text.includes('run: command -v rsync'), 'a missing rsync fails instead of skipping');
  assert.ok(
    text.includes('node .github/scripts/web-game-template.mjs check'),
    'the drift check runs',
  );
  assert.ok(
    text.includes('BASE_REVISION: ${{ github.event.pull_request.base.sha }}'),
    'the drift check can tell files a pull request edited from files already behind',
  );
});

test('pages.yml has a literal name and an expression run-name', () => {
  const pagesLines = lines('pages.yml');
  assert.equal(pagesLines[0], 'name: Publish Pages');
  assert.equal(pagesLines[1], 'run-name: Publish ${{ github.event.repository.name }}');
});

test('pages-build.yml runs pull request code with a read-only token and no write permission', () => {
  const text = read('pages-build.yml');
  assert.equal(lines('pages-build.yml')[0], 'name: Build Pages');
  assert.ok(text.includes('  pull_request:'));
  assert.ok(!/(contents|pages|id-token|actions): write/.test(text));
  assert.ok(text.includes('persist-credentials: false'));
  assert.ok(text.includes('node .github/scripts/web-game-config.mjs >> "$GITHUB_OUTPUT"'));
});

test('pages.yml publishes only from workflow_run of Build Pages and never checks out the run head', () => {
  const text = read('pages.yml');
  assert.ok(text.includes('  workflow_run:'));
  assert.ok(text.includes('workflows: [Build Pages]'));
  assert.ok(
    !text.includes('head_sha }}'),
    'a privileged job must not check out or run the triggering head',
  );
  assert.ok(!text.includes('npm '), 'a privileged job must not run package scripts');
  assert.ok(
    !text.includes('steps.config.'),
    'a privileged job must not take pull request configuration',
  );
  assert.ok(
    !text.includes('web-game-config'),
    'a privileged job must not read the pull request configuration',
  );
});

test('pages.yml checks the build file, the main tip for dispatch and push, and skips forks', () => {
  const text = read('pages.yml');
  const productionBranch = text.indexOf(
    "run.event === 'push' || run.event === 'workflow_dispatch'",
  );
  const headShaCheck = text.indexOf('main.data.commit.sha !== run.head_sha');
  const dispatchHandling = text.indexOf("if (run.event === 'workflow_dispatch') {");
  assert.ok(
    productionBranch !== -1 && headShaCheck > productionBranch,
    'push and dispatch share the main sha check',
  );
  assert.ok(
    dispatchHandling > headShaCheck,
    'dispatch preview handling comes after the main sha check',
  );
  assert.ok(text.includes('pages-build\\.yml'), 'the triggering workflow file is verified');
  assert.ok(
    text.includes("candidate.base?.ref === 'main'"),
    'the pull request is chosen from main-targeting associations',
  );
  assert.ok(text.includes("pull.base.ref !== 'main'"));
  assert.ok(text.includes("return skip('Fork runs are never published.')"));
  assert.ok(
    text.includes('github.event.workflow_run.head_repository.full_name == github.repository'),
  );
  assert.ok(
    text.includes('outputs.prune.push('),
    'closed pull request previews are pruned on production publishes',
  );
});

test('pages.yml falls back to the metadata number as a lookup key only, verified against the API', () => {
  const text = read('pages.yml');
  const fallback = text.indexOf('candidates.length === 0 && Number.isSafeInteger(metadata.number)');
  assert.ok(fallback !== -1, 'a closed pull request needs the metadata lookup fallback');
  const verification = text.slice(fallback, text.indexOf('candidates = [named]'));
  for (const check of [
    'named.head.sha === run.head_sha',
    'named.head.ref === run.head_branch',
    "named.base.ref === 'main'",
    'named.head.repo?.full_name === fullName',
  ]) {
    assert.ok(verification.includes(check), check);
  }
});
