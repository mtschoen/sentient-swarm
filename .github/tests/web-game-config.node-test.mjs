import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatOutputs, parseWebGameConfiguration } from '../scripts/web-game-config.mjs';

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function configuration(overrides = {}, scriptOverrides = {}) {
  return JSON.stringify({
    nodeVersion: '24',
    outputDirectory: 'dist',
    basePath: 'argument',
    scripts: {
      build: 'build',
      test: 'test',
      coverage: 'coverage',
      lint: 'lint',
      formatCheck: 'format:check',
      ...scriptOverrides,
    },
    ...overrides,
  });
}

test('this repository has a valid configuration', () => {
  const text = readFileSync(join(repositoryRoot, '.github', 'web-game.json'), 'utf8');
  assert.doesNotThrow(() => parseWebGameConfiguration(text));
});

test('outputs name every step, with switched-off steps empty', () => {
  const parsed = parseWebGameConfiguration(
    configuration({}, { lint: null, formatCheck: undefined }),
  );
  assert.equal(
    formatOutputs(parsed),
    [
      'node-version=24',
      'output-directory=dist',
      'base-path=argument',
      'build-script=build',
      'test-script=test',
      'coverage-script=coverage',
      'lint-script=',
      'format-check-script=',
      '',
    ].join('\n'),
  );
});

test('script names that could inject shell or output lines are rejected', () => {
  for (const bad of ['', 'build && curl x', 'build\nextra=1', '-rf', 'a b', 7]) {
    assert.throws(
      () => parseWebGameConfiguration(configuration({}, { build: bad })),
      JSON.stringify(bad),
    );
    if (bad !== '') {
      assert.throws(
        () => parseWebGameConfiguration(configuration({}, { lint: bad })),
        JSON.stringify(bad),
      );
    }
  }
  assert.throws(() => parseWebGameConfiguration(configuration({}, { lint: '' })));
});

test('the output directory stays inside the checkout', () => {
  for (const bad of ['../dist', '/dist', 'dist/../..', '.hidden', 'dist/', '']) {
    assert.throws(() => parseWebGameConfiguration(configuration({ outputDirectory: bad })), bad);
  }
  assert.equal(
    parseWebGameConfiguration(configuration({ outputDirectory: 'build/site.v2' })).outputDirectory,
    'build/site.v2',
  );
});

test('node version, base path mode, required scripts and unknown keys are validated', () => {
  assert.throws(() => parseWebGameConfiguration(configuration({ nodeVersion: 24 })));
  assert.throws(() => parseWebGameConfiguration(configuration({ nodeVersion: 'latest' })));
  assert.throws(() => parseWebGameConfiguration(configuration({ basePath: 'both' })));
  assert.throws(() => parseWebGameConfiguration(configuration({ outputDirectroy: 'dist' })));
  assert.throws(() => parseWebGameConfiguration(configuration({}, { typecheck: 'typecheck' })));
  assert.throws(() => parseWebGameConfiguration(configuration({}, { test: null })));
  assert.throws(() => parseWebGameConfiguration('[]'));
  assert.equal(
    parseWebGameConfiguration(configuration({ nodeVersion: '22.12' })).nodeVersion,
    '22.12',
  );
});

test('nodeVersion below major 22 is rejected, since the shared scripts need it', () => {
  for (const tooOld of ['20', '21.7.3', '18.20']) {
    assert.throws(
      () => parseWebGameConfiguration(configuration({ nodeVersion: tooOld })),
      /minimum major version 22/,
    );
  }
  for (const supported of ['22', '22.0.0', '24', '100']) {
    assert.equal(
      parseWebGameConfiguration(configuration({ nodeVersion: supported })).nodeVersion,
      supported,
    );
  }
});
