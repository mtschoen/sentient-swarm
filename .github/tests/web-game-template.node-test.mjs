// The drift check and sync run against in-memory readers here; only CI and the sync command
// reach the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findDrift,
  gitHubReader,
  localReader,
  manifestPath,
  parseManifest,
  readCanonicalSet,
  writeCanonicalFiles,
} from '../scripts/web-game-template.mjs';

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function manifestText(files = [manifestPath, '.github/scripts/a.sh']) {
  return JSON.stringify({ canonicalRepository: 'owner/game', canonicalReference: 'main', files });
}

function memoryReader(files) {
  return async (path) => (path in files ? files[path] : null);
}

test('this repository carries every shared file its manifest lists', () => {
  const manifest = parseManifest(readFileSync(join(repositoryRoot, manifestPath), 'utf8'));
  for (const path of manifest.files) {
    assert.ok(existsSync(join(repositoryRoot, path)), path);
  }
  // The configuration is the one repository-specific file and must never be overwritten by a sync.
  assert.ok(!manifest.files.includes('.github/web-game.json'));
});

test('the manifest rejects unsafe paths and must list itself', () => {
  for (const bad of [
    '../outside',
    '/etc/passwd',
    '.git/config',
    'docs/../../x',
    'single',
    '.github/.hidden',
  ]) {
    assert.throws(() => parseManifest(manifestText([manifestPath, bad])), bad);
  }
  assert.throws(() => parseManifest(manifestText(['.github/scripts/a.sh'])));
  assert.throws(() =>
    parseManifest(
      JSON.stringify({
        canonicalRepository: 'no-slash',
        canonicalReference: 'main',
        files: [manifestPath],
      }),
    ),
  );
  assert.throws(() =>
    parseManifest(
      JSON.stringify({
        canonicalRepository: 'owner/game',
        canonicalReference: '../x',
        files: [manifestPath],
      }),
    ),
  );
});

test('drift reports missing and different files, ignoring CRLF line endings', async () => {
  const canonicalFiles = await readCanonicalSet(
    memoryReader({
      [manifestPath]: manifestText([manifestPath, '.github/scripts/a.sh', 'docs/b.md']),
      '.github/scripts/a.sh': 'echo one\n',
      'docs/b.md': 'doc\n',
    }),
  );
  const local = memoryReader({
    [manifestPath]: manifestText([manifestPath, '.github/scripts/a.sh', 'docs/b.md']).concat('\n'),
    '.github/scripts/a.sh': 'echo one\r\n',
  });
  assert.deepEqual(await findDrift({ canonicalFiles, readLocal: local }), [
    { path: manifestPath, reason: 'different' },
    { path: 'docs/b.md', reason: 'missing' },
  ]);
});

test('a file listed upstream but absent there fails loudly instead of passing', async () => {
  await assert.rejects(
    readCanonicalSet(memoryReader({ [manifestPath]: manifestText() })),
    /missing/,
  );
  await assert.rejects(readCanonicalSet(memoryReader({})), /no \.github/);
});

test('sync writes the canonical files with LF endings and reads them back without drift', async () => {
  const target = mkdtempSync(join(tmpdir(), 'web-game-sync-'));
  try {
    const canonicalFiles = await readCanonicalSet(
      memoryReader({ [manifestPath]: manifestText(), '.github/scripts/a.sh': 'echo one\r\n' }),
    );
    writeCanonicalFiles({ canonicalFiles, target });
    assert.equal(readFileSync(join(target, '.github/scripts/a.sh'), 'utf8'), 'echo one\n');
    assert.deepEqual(await findDrift({ canonicalFiles, readLocal: localReader(target) }), []);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test('the GitHub reader asks the contents API for raw content at the reference', async () => {
  const requests = [];
  const responses = [
    { status: 200, ok: true, text: async () => 'content' },
    { status: 404, ok: false },
    { status: 403, ok: false },
  ];
  const fetchImplementation = async (url, options) => {
    requests.push({ url, options });
    return responses.shift();
  };
  const read = gitHubReader({
    repository: 'owner/game',
    reference: 'main',
    token: 'secret',
    fetchImplementation,
  });
  assert.equal(await read('docs/b.md'), 'content');
  assert.equal(await read('docs/missing.md'), null);
  await assert.rejects(read('docs/limited.md'), /HTTP 403/);
  assert.equal(
    requests[0].url,
    'https://api.github.com/repos/owner/game/contents/docs/b.md?ref=main',
  );
  assert.equal(requests[0].options.headers.Accept, 'application/vnd.github.raw+json');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer secret');
  const anonymous = gitHubReader({
    repository: 'owner/game',
    reference: 'main',
    token: '',
    fetchImplementation: async (url, options) => {
      assert.equal(options.headers.Authorization, undefined);
      return { status: 200, ok: true, text: async () => '' };
    },
  });
  assert.equal(await anonymous('docs/b.md'), '');
});
