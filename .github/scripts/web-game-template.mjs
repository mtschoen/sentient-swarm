// Drift check and sync for the shared web game pipeline. The manifest (.github/web-game-template.json)
// lists the files every game repository carries byte for byte; the canonical copy is the default
// branch of canonicalRepository below.
//   node .github/scripts/web-game-template.mjs check
//     Compares the current directory with the canonical copy and prints a diff per drifted file.
//     On a pull request (BASE_REVISION set), a shared file the pull request itself changed away
//     from the canonical copy fails; a file that was already behind is only a warning. On any
//     other event every difference is a warning.
//   node .github/scripts/web-game-template.mjs sync [--from <directory>] [<target>]
//     Writes the canonical files into <target> (default: the current directory). With --from they
//     are read from that directory's working tree as checked out, otherwise from the forge the
//     job runs on (GitHub outside CI).
// Only the forge reader touches the network; tests pass their own readers and fetch fakes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const manifestPath = '.github/web-game-template.json';
// Constants rather than manifest values: a pull request controls the manifest, and a manifest that
// named its own repository as canonical would otherwise skip the comparison.
export const canonicalRepository = 'mtschoen/sentient-swarm';
export const canonicalReference = 'main';
export const gitHubApiUrl = 'https://api.github.com';
export const syncCommand = 'node .github/scripts/web-game-template.mjs sync';

// Relative paths whose segments never start with a dot unless the first is .github or .gitea.
const sharedPathPattern =
  /^(\.github|\.gitea|[A-Za-z0-9_-][A-Za-z0-9_.-]*)(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/;
const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const revisionPattern = /^[0-9a-f]{40}$/;

export function parseManifest(text) {
  const manifest = JSON.parse(text);
  if (
    manifest.canonicalRepository !== canonicalRepository ||
    manifest.canonicalReference !== canonicalReference
  ) {
    throw new Error(
      `${manifestPath} names ${manifest.canonicalRepository}@${manifest.canonicalReference}, but the ` +
        `canonical copy is fixed in web-game-template.mjs as ${canonicalRepository}@${canonicalReference}.`,
    );
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error(`${manifestPath}: files must be a non-empty list.`);
  }
  for (const path of manifest.files) {
    if (typeof path !== 'string' || !sharedPathPattern.test(path)) {
      throw new Error(`${manifestPath}: ${JSON.stringify(path)} is not a safe relative path.`);
    }
  }
  if (!manifest.files.includes(manifestPath)) {
    throw new Error(`${manifestPath}: the manifest must list itself so it is shared too.`);
  }
  return manifest;
}

// Git stores these files with LF endings (.gitattributes), so a Windows working tree with CRLF
// endings holds the same content and must not count as drift.
function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, '\n');
}

function sameText(first, second) {
  if (first === null || second === null) return first === second;
  return normalizeLineEndings(first) === normalizeLineEndings(second);
}

export function localReader(root) {
  return async (path) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  };
}

const defaultSleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

// Where the canonical copy lives for the forge this job runs on. Both GitHub and Gitea set
// GITHUB_API_URL to their own API base; outside CI it is unset and GitHub is meant. On GitHub the
// canonical repository is the constant above. On any other forge the game repositories share one
// owner there too, so the canonical copy is that owner's repository of the same name; deriving it
// keeps the forge's address out of the shared files.
export function canonicalSource(environment = process.env) {
  const apiUrl = (environment.GITHUB_API_URL || gitHubApiUrl).replace(/\/+$/, '');
  if (apiUrl === gitHubApiUrl) {
    return { forge: 'github', apiUrl, repository: canonicalRepository };
  }
  const [owner, name, extra] = (environment.GITHUB_REPOSITORY ?? '').split('/');
  if (!ownerPattern.test(owner ?? '') || !name || extra !== undefined) {
    throw new Error(
      `GITHUB_REPOSITORY must be owner/repository on a forge other than GitHub, got: ${environment.GITHUB_REPOSITORY}`,
    );
  }
  return {
    forge: 'gitea',
    apiUrl,
    repository: `${owner}/${canonicalRepository.split('/')[1]}`,
  };
}

// Raw file content at a reference. GitHub: the contents API with the raw media type rather than
// raw.githubusercontent.com, a CDN that keeps serving a file for about five minutes after a push,
// which would report a fresh fix as drift. Gitea: its raw endpoint, which reads the repository
// directly. Server errors and network failures are retried, since one flaky request should not
// fail the job.
export function forgeReader({
  forge,
  apiUrl,
  repository,
  reference,
  token,
  fetchImplementation = fetch,
  sleep = defaultSleep,
  attempts = 3,
}) {
  const query = `?ref=${encodeURIComponent(reference)}`;
  const urlFor =
    forge === 'github'
      ? (path) => `${apiUrl}/repos/${repository}/contents/${path}${query}`
      : (path) => `${apiUrl}/repos/${repository}/raw/${path}${query}`;
  const headers = { 'User-Agent': 'web-game-template' };
  if (forge === 'github') headers.Accept = 'application/vnd.github.raw+json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return async (path) => {
    const url = urlFor(path);
    for (let attempt = 1; ; attempt += 1) {
      let response;
      try {
        response = await fetchImplementation(url, { headers });
      } catch (error) {
        if (attempt >= attempts) {
          throw new Error(`GET ${url} failed: ${error.message}`, { cause: error });
        }
        await sleep(1000 * attempt);
        continue;
      }
      if (response.status === 404) return null;
      if (response.ok) return response.text();
      if (response.status < 500 || attempt >= attempts) {
        throw new Error(`GET ${url} failed with HTTP ${response.status}.`);
      }
      await sleep(1000 * attempt);
    }
  };
}

export function gitHubReader(options) {
  return forgeReader({ forge: 'github', apiUrl: gitHubApiUrl, ...options });
}

// Reads the canonical manifest first, so a file added upstream is checked before this repository
// has ever heard of it.
export async function readCanonicalSet(readCanonical) {
  const manifestText = await readCanonical(manifestPath);
  if (manifestText === null) throw new Error(`The canonical source has no ${manifestPath}.`);
  const manifest = parseManifest(manifestText);
  const files = new Map();
  for (const path of manifest.files) {
    const text = await readCanonical(path);
    if (text === null) {
      throw new Error(`The canonical manifest lists ${path}, but the file is missing.`);
    }
    files.set(path, text);
  }
  return files;
}

export async function findDrift({ canonicalFiles, readLocal }) {
  const drift = [];
  for (const [path, canonicalText] of canonicalFiles) {
    const localText = await readLocal(path);
    if (!sameText(localText, canonicalText)) {
      drift.push({ path, reason: localText === null ? 'missing' : 'different', localText });
    }
  }
  return drift;
}

// A drifted file fails only when the change under review made it so: it differs from the base
// revision (a file deleted by the change, or added differently, counts). Without a base revision
// (a push) every drifted file is a warning; the pull request gate already ran.
export async function classifyDrift({ drift, readBase }) {
  const classified = [];
  for (const item of drift) {
    let severity = 'warning';
    if (readBase) {
      const baseText = await readBase(item.path);
      if (!sameText(item.localText, baseText)) severity = 'error';
    }
    classified.push({ ...item, severity });
  }
  return classified;
}

export function annotation({ path, reason, severity }, repository = canonicalRepository) {
  if (severity === 'error') {
    return `::error file=${path}::This change makes ${path} differ from the canonical copy in ${repository}. Edit shared files there, then sync.`;
  }
  return `::warning file=${path}::Template update available: ${path} is ${reason} compared with ${repository}. Run \`${syncCommand}\`.`;
}

export function writeCanonicalFiles({ canonicalFiles, target }) {
  for (const [path, text] of canonicalFiles) {
    const full = join(target, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, normalizeLineEndings(text));
  }
}

// Both copies go under one scratch directory as local/<path> and canonical/<path>, so the diff
// headers name the shared file instead of two long temporary paths.
function showDiff({ classified, canonicalFiles, repository }) {
  const scratch = mkdtempSync(join(tmpdir(), 'web-game-template-'));
  try {
    for (const item of classified) {
      console.log(annotation(item, repository));
      const copies = { canonical: canonicalFiles.get(item.path) };
      if (item.localText !== null) copies.local = item.localText;
      for (const [side, text] of Object.entries(copies)) {
        mkdirSync(dirname(join(scratch, side, item.path)), { recursive: true });
        writeFileSync(join(scratch, side, item.path), normalizeLineEndings(text));
      }
      const localSide = item.localText === null ? '/dev/null' : `local/${item.path}`;
      // Read as: changes that would turn this repository's copy into the canonical one.
      spawnSync(
        'git',
        ['diff', '--no-index', '--no-color', '--', localSide, `canonical/${item.path}`],
        { cwd: scratch, stdio: 'inherit' },
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function parseArguments(argumentList, workingDirectory = process.cwd()) {
  const options = { command: argumentList[0], from: null, target: workingDirectory };
  for (let index = 1; index < argumentList.length; index += 1) {
    if (argumentList[index] === '--from') {
      const value = argumentList[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--from needs a directory: the canonical checkout to copy from.');
      }
      options.from = resolve(workingDirectory, value);
      index += 1;
    } else {
      options.target = resolve(workingDirectory, argumentList[index]);
    }
  }
  return options;
}

function jobToken() {
  return process.env.GITHUB_TOKEN;
}

// The canonical copy is read anonymously on Gitea, where the job token is scoped to the job's own
// repository; the template repository is public on both forges.
function canonicalReader(options, source) {
  if (options.from) return localReader(options.from);
  return forgeReader({
    ...source,
    reference: canonicalReference,
    token: source.forge === 'github' ? jobToken() : '',
  });
}

async function check(options) {
  const source = canonicalSource();
  const { repository } = source;
  // The canonical repository defines the template, so it cannot drift from itself.
  if (process.env.GITHUB_REPOSITORY === repository) {
    console.log(`This is ${repository}, the canonical copy; nothing to compare.`);
    return 0;
  }
  // Validates the local manifest too, so a manifest pointing elsewhere fails here.
  parseManifest(readFileSync(join(options.target, manifestPath), 'utf8'));
  const canonicalFiles = await readCanonicalSet(canonicalReader(options, source));
  const drift = await findDrift({ canonicalFiles, readLocal: localReader(options.target) });
  if (drift.length === 0) {
    console.log(`All ${canonicalFiles.size} shared files match ${repository}.`);
    return 0;
  }
  const baseRevision = process.env.BASE_REVISION ?? '';
  if (baseRevision && !revisionPattern.test(baseRevision)) {
    throw new Error(`BASE_REVISION must be a full commit SHA, got: ${baseRevision}`);
  }
  const readBase = baseRevision
    ? forgeReader({
        forge: source.forge,
        apiUrl: source.apiUrl,
        repository: process.env.GITHUB_REPOSITORY,
        reference: baseRevision,
        token: jobToken(),
      })
    : null;
  const classified = await classifyDrift({ drift, readBase });
  showDiff({ classified, canonicalFiles, repository });
  const errors = classified.filter((item) => item.severity === 'error').length;
  console.log(
    `${classified.length} shared file(s) differ from ${repository}; ${errors} changed by ` +
      `this change. Shared files are edited in ${repository} and brought here by: ${syncCommand}`,
  );
  return errors > 0 ? 1 : 0;
}

async function main(argumentList) {
  const options = parseArguments(argumentList);
  if (options.command === 'check') return check(options);
  if (options.command === 'sync') {
    const source = options.from ? null : canonicalSource();
    const canonicalFiles = await readCanonicalSet(canonicalReader(options, source));
    writeCanonicalFiles({ canonicalFiles, target: options.target });
    console.log(`Wrote ${canonicalFiles.size} shared files into ${options.target}.`);
    return 0;
  }
  console.error('Usage: web-game-template.mjs check | sync [--from <directory>] [<target>]');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`web-game-template: ${error.message}`);
    process.exitCode = 1;
  }
}
