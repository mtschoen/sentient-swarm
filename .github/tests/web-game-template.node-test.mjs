// The drift check and sync run against in-memory readers here; only CI and the sync command
// reach the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  annotation,
  canonicalReference,
  canonicalRepository,
  canonicalSource,
  classifyDrift,
  findDrift,
  forgeReader,
  gitHubApiUrl,
  gitHubReader,
  localReader,
  manifestPath,
  parseArguments,
  parseManifest,
  readCanonicalSet,
  writeCanonicalFiles,
} from '../scripts/web-game-template.mjs';

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function manifestText(files = [manifestPath, '.github/scripts/a.sh']) {
  return JSON.stringify({ canonicalRepository, canonicalReference, files });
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
    '.gitea/.hidden',
    '.other/workflows/a.yml',
  ]) {
    assert.throws(() => parseManifest(manifestText([manifestPath, bad])), bad);
  }
  assert.throws(() => parseManifest(manifestText(['.github/scripts/a.sh'])));
});

test('the manifest accepts files under .gitea for the Gitea workflows', () => {
  const manifest = parseManifest(manifestText([manifestPath, '.gitea/workflows/web-game.yml']));
  assert.ok(manifest.files.includes('.gitea/workflows/web-game.yml'));
});

test('a manifest naming another canonical repository or branch fails instead of skipping', () => {
  // A consumer pull request could otherwise name itself canonical and pass trivially.
  for (const [repository, reference] of [
    ['mtschoen/polyphase', canonicalReference],
    [canonicalRepository, 'feature'],
  ]) {
    const text = JSON.stringify({
      canonicalRepository: repository,
      canonicalReference: reference,
      files: [manifestPath],
    });
    assert.throws(() => parseManifest(text), /canonical copy is fixed/);
  }
  assert.equal(canonicalRepository, 'mtschoen/sentient-swarm');
  assert.equal(canonicalReference, 'main');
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
  const drift = await findDrift({ canonicalFiles, readLocal: local });
  assert.deepEqual(
    drift.map(({ path, reason }) => ({ path, reason })),
    [
      { path: manifestPath, reason: 'different' },
      { path: 'docs/b.md', reason: 'missing' },
    ],
  );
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

test('on a pull request only files the change moved away from the canonical copy fail', async () => {
  const canonicalFiles = new Map([
    ['a/edited.sh', 'canonical\n'],
    ['a/behind.sh', 'canonical\n'],
    ['a/deleted.sh', 'canonical\n'],
    ['a/added-upstream.sh', 'canonical\n'],
    ['a/added-here.sh', 'canonical\n'],
    ['a/crlf-only.sh', 'canonical\n'],
  ]);
  const local = memoryReader({
    'a/edited.sh': 'edited by the pull request\n',
    'a/behind.sh': 'old template\n',
    'a/added-here.sh': 'added by the pull request\n',
    'a/crlf-only.sh': 'old template\r\n',
  });
  const base = memoryReader({
    'a/edited.sh': 'old template\n',
    'a/behind.sh': 'old template\n',
    'a/deleted.sh': 'old template\n',
    'a/crlf-only.sh': 'old template\n',
  });
  const drift = await findDrift({ canonicalFiles, readLocal: local });
  const classified = await classifyDrift({ drift, readBase: base });
  assert.deepEqual(Object.fromEntries(classified.map((item) => [item.path, item.severity])), {
    'a/edited.sh': 'error',
    'a/behind.sh': 'warning',
    'a/deleted.sh': 'error',
    'a/added-upstream.sh': 'warning',
    'a/added-here.sh': 'error',
    'a/crlf-only.sh': 'warning',
  });
  assert.match(annotation(classified[0]), /^::error file=a\/edited\.sh::/);
  assert.match(
    annotation(classified[1]),
    /^::warning file=a\/behind\.sh::Template update available/,
  );
  assert.ok(annotation(classified[1]).includes('node .github/scripts/web-game-template.mjs sync'));
});

test('without a base revision (a push) every drifted file is a warning', async () => {
  const canonicalFiles = new Map([['a/edited.sh', 'canonical\n']]);
  const drift = await findDrift({ canonicalFiles, readLocal: memoryReader({}) });
  const classified = await classifyDrift({ drift, readBase: null });
  assert.deepEqual(
    classified.map((item) => item.severity),
    ['warning'],
  );
});

test('the GitHub reader retries server and network errors with backoff, never client errors', async () => {
  const delays = [];
  const sleep = async (milliseconds) => delays.push(milliseconds);
  const sequence = (items) => {
    let calls = 0;
    const fetchImplementation = async () => {
      const next = items[calls];
      calls += 1;
      if (next instanceof Error) throw next;
      return next;
    };
    return { fetchImplementation, calls: () => calls };
  };
  const ok = { status: 200, ok: true, text: async () => 'content' };
  const flaky = sequence([new Error('socket hang up'), { status: 502, ok: false }, ok]);
  const read = gitHubReader({ repository: 'owner/game', reference: 'main', sleep, ...flaky });
  assert.equal(await read('docs/b.md'), 'content');
  assert.equal(flaky.calls(), 3);
  assert.deepEqual(delays, [1000, 2000]);

  const down = sequence([
    { status: 503, ok: false },
    { status: 503, ok: false },
    { status: 503, ok: false },
    ok,
  ]);
  await assert.rejects(
    gitHubReader({ repository: 'owner/game', reference: 'main', sleep, ...down })('x/y'),
    /HTTP 503/,
  );
  assert.equal(down.calls(), 3);

  const offline = sequence([new Error('a'), new Error('b'), new Error('c')]);
  await assert.rejects(
    gitHubReader({ repository: 'owner/game', reference: 'main', sleep, ...offline })('x/y'),
    /failed: c/,
  );

  const forbidden = sequence([{ status: 403, ok: false }, ok]);
  await assert.rejects(
    gitHubReader({ repository: 'owner/game', reference: 'main', sleep, ...forbidden })('x/y'),
    /HTTP 403/,
  );
  assert.equal(forbidden.calls(), 1);
});

test('--from needs a value, and paths resolve against the working directory', () => {
  assert.throws(() => parseArguments(['sync', '--from'], '/work'), /--from needs a directory/);
  assert.throws(() => parseArguments(['sync', '--from', '--other'], '/work'), /--from needs/);
  const options = parseArguments(['sync', '--from', 'canonical', 'game'], '/work');
  assert.equal(options.from, resolve('/work', 'canonical'));
  assert.equal(options.target, resolve('/work', 'game'));
  assert.equal(parseArguments(['check'], '/work').target, '/work');
});

test('on GitHub, and outside CI, the canonical copy is the fixed GitHub repository', () => {
  const expected = { forge: 'github', apiUrl: gitHubApiUrl, repository: canonicalRepository };
  assert.deepEqual(canonicalSource({}), expected);
  assert.deepEqual(
    canonicalSource({
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_REPOSITORY: 'other/polyphase',
    }),
    expected,
  );
});

test("on another forge the canonical copy is the same owner's template repository there", () => {
  assert.deepEqual(
    canonicalSource({
      GITHUB_API_URL: 'https://forge.example/api/v1/',
      GITHUB_REPOSITORY: 'someone/polyphase',
    }),
    {
      forge: 'gitea',
      apiUrl: 'https://forge.example/api/v1',
      repository: 'someone/sentient-swarm',
    },
  );
  for (const repository of [undefined, '', 'no-slash', 'a/b/c', '../x', '/game']) {
    assert.throws(
      () =>
        canonicalSource({
          GITHUB_API_URL: 'https://forge.example/api/v1',
          GITHUB_REPOSITORY: repository,
        }),
      /owner\/repository/,
      String(repository),
    );
  }
});

test('the Gitea reader asks the raw endpoint at the reference without the GitHub media type', async () => {
  const requests = [];
  const responses = [
    { status: 200, ok: true, text: async () => 'content' },
    { status: 404, ok: false },
    { status: 502, ok: false },
    { status: 200, ok: true, text: async () => 'after retry' },
  ];
  const delays = [];
  const read = forgeReader({
    forge: 'gitea',
    apiUrl: 'https://forge.example/api/v1',
    repository: 'someone/sentient-swarm',
    reference: 'feature/x',
    token: '',
    sleep: async (milliseconds) => delays.push(milliseconds),
    fetchImplementation: async (url, options) => {
      requests.push({ url, options });
      return responses.shift();
    },
  });
  assert.equal(await read('.gitea/workflows/web-game.yml'), 'content');
  assert.equal(await read('docs/missing.md'), null);
  assert.equal(await read('docs/flaky.md'), 'after retry');
  assert.equal(
    requests[0].url,
    'https://forge.example/api/v1/repos/someone/sentient-swarm/raw/.gitea/workflows/web-game.yml?ref=feature%2Fx',
  );
  assert.deepEqual(requests[0].options.headers, { 'User-Agent': 'web-game-template' });
  assert.deepEqual(delays, [1000]);
  const withToken = forgeReader({
    forge: 'gitea',
    apiUrl: 'https://forge.example/api/v1',
    repository: 'someone/polyphase',
    reference: 'main',
    token: 'job-token',
    fetchImplementation: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer job-token');
      return { status: 403, ok: false };
    },
  });
  await assert.rejects(withToken('x/y'), /HTTP 403/);
});

test('annotations name the canonical repository of the forge in use', () => {
  const item = { path: 'a/b.sh', reason: 'different', severity: 'warning' };
  assert.ok(annotation(item).includes(canonicalRepository));
  assert.ok(
    annotation(item, 'someone/sentient-swarm').includes('compared with someone/sentient-swarm.'),
  );
});
