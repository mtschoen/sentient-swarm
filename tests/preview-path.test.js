import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { pullRequestPreviewPath, branchPreviewPath } = require('../.github/scripts/preview-path.cjs');

test('pull request previews live under pr-preview and reject bad numbers', () => {
  assert.equal(pullRequestPreviewPath(12), 'pr-preview/pr-12');
  for (const bad of [0, -1, 1.5, Number.NaN, '7']) {
    assert.throws(() => pullRequestPreviewPath(bad));
  }
});

test('branch previews are slugged, hashed and accepted by the assembly path pattern', () => {
  const assemblyPattern = /^branch-preview\/[a-zA-Z0-9-]+$/;
  const slash = branchPreviewPath('fix/mobile');
  const dash = branchPreviewPath('fix-mobile');
  assert.match(slash, assemblyPattern);
  assert.match(dash, assemblyPattern);
  assert.notEqual(slash, dash);
  assert.match(branchPreviewPath('../../etc'), assemblyPattern);
  assert.equal(branchPreviewPath('fix/mobile'), slash);
});
