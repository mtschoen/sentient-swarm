// Fixed-spelling checks over this repository's own workflows. The shared web game pipeline
// workflows are checked by .github/tests/workflows.test.mjs. No YAML parser is available and none
// may be added (no new dependency), so these tests read lines and substrings, never parse YAML.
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

test('check.yml runs on every push and pull request with a read-only token', () => {
  const checkLines = lines('check.yml').map((line) => line.replace(/\r$/, ''));
  assert.ok(!checkLines.some((line) => line.includes('continue-on-error')), 'the software-GPU job never continues on error since its first green run');
  assert.ok(checkLines.includes('on:'));
  assert.ok(checkLines.includes('  push:'));
  assert.ok(checkLines.includes('  pull_request:'));
  assert.ok(checkLines.includes('permissions:'));
  assert.ok(checkLines.includes('  contents: read'));
  assert.ok(checkLines.includes('  gpu-software:'));
  assert.ok(!checkLines.some((line) => line.includes('pull_request_target')));
});

test('browser.yml never runs for pull requests and keeps the guards', () => {
  const text = readFileSync(join(workflowDirectory, 'browser.yml'), 'utf8');
  assert.ok(!text.includes('pull_request'));
  assert.ok(text.includes('persist-credentials: false'));
  assert.ok(text.includes('contents: read'));
  assert.ok(text.includes("if: github.repository_owner == 'mtschoen'"));
});

test('the shared web game pipeline is configured for this repository', () => {
  const configuration = JSON.parse(readFileSync(join(workflowDirectory, '..', 'web-game.json'), 'utf8'));
  // vite.config.js reads PAGES_BASE, so the base path needs no command-line argument.
  assert.equal(configuration.basePath, 'environment');
  assert.equal(configuration.scripts.coverage, 'coverage');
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
