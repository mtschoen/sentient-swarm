// Drift check and sync for the shared web game pipeline. The manifest (.github/web-game-template.json)
// names the canonical repository and the files every game repository carries byte for byte.
//   node .github/scripts/web-game-template.mjs check
//     Compares the current directory with the canonical default branch; exits 1 with a diff on drift.
//   node .github/scripts/web-game-template.mjs sync [--from <canonical checkout>] [<target>]
//     Writes the canonical files into <target> (default: the current directory), read from a local
//     canonical checkout with --from, otherwise from GitHub.
// Only the GitHub reader touches the network; tests pass their own readers.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const manifestPath = '.github/web-game-template.json';

const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const referencePattern = /^[A-Za-z0-9_./-]+$/;
// Relative paths whose segments never start with a dot unless the segment is .github.
const sharedPathPattern =
  /^(\.github|[A-Za-z0-9_-][A-Za-z0-9_.-]*)(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/;

export function parseManifest(text) {
  const manifest = JSON.parse(text);
  if (!repositoryPattern.test(manifest.canonicalRepository ?? '')) {
    throw new Error(`${manifestPath}: canonicalRepository must look like owner/name.`);
  }
  if (
    !referencePattern.test(manifest.canonicalReference ?? '') ||
    manifest.canonicalReference.includes('..')
  ) {
    throw new Error(`${manifestPath}: canonicalReference must be a branch name.`);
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

export function localReader(root) {
  return async (path) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  };
}

// The contents API rather than raw.githubusercontent.com: the raw host is a CDN that keeps serving
// a file for about five minutes after a push, which would report a fresh fix as drift.
export function gitHubReader({ repository, reference, token, fetchImplementation = fetch }) {
  return async (path) => {
    const url = `https://api.github.com/repos/${repository}/contents/${path}?ref=${encodeURIComponent(reference)}`;
    const headers = {
      Accept: 'application/vnd.github.raw+json',
      'User-Agent': 'web-game-template',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImplementation(url, { headers });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}.`);
    return response.text();
  };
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
    if (text === null)
      throw new Error(`The canonical manifest lists ${path}, but the file is missing.`);
    files.set(path, text);
  }
  return files;
}

export async function findDrift({ canonicalFiles, readLocal }) {
  const drift = [];
  for (const [path, canonicalText] of canonicalFiles) {
    const localText = await readLocal(path);
    if (localText === null) {
      drift.push({ path, reason: 'missing' });
    } else if (normalizeLineEndings(localText) !== normalizeLineEndings(canonicalText)) {
      drift.push({ path, reason: 'different' });
    }
  }
  return drift;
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
function showDiff({ drift, canonicalFiles, root }) {
  const scratch = mkdtempSync(join(tmpdir(), 'web-game-template-'));
  try {
    for (const { path, reason } of drift) {
      console.log(`::error file=${path}::${path} is ${reason} compared with the canonical copy.`);
      const copies = { canonical: canonicalFiles.get(path) };
      if (reason !== 'missing') copies.local = readFileSync(join(root, path), 'utf8');
      for (const [side, text] of Object.entries(copies)) {
        mkdirSync(dirname(join(scratch, side, path)), { recursive: true });
        writeFileSync(join(scratch, side, path), normalizeLineEndings(text));
      }
      const localSide = reason === 'missing' ? '/dev/null' : `local/${path}`;
      // Read as: changes that would turn this repository's copy into the canonical one.
      spawnSync('git', ['diff', '--no-index', '--no-color', '--', localSide, `canonical/${path}`], {
        cwd: scratch,
        stdio: 'inherit',
      });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function parseArguments(argumentList) {
  const options = { command: argumentList[0], from: null, target: process.cwd() };
  for (let index = 1; index < argumentList.length; index += 1) {
    if (argumentList[index] === '--from') {
      options.from = resolve(argumentList[(index += 1)] ?? '');
    } else {
      options.target = resolve(argumentList[index]);
    }
  }
  return options;
}

async function main(argumentList) {
  const options = parseArguments(argumentList);
  // The manifest beside this script names the canonical repository, so a first sync into a
  // repository that has no manifest yet still works.
  const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const localManifest = parseManifest(readFileSync(join(scriptRoot, manifestPath), 'utf8'));
  const readCanonical = options.from
    ? localReader(options.from)
    : gitHubReader({
        repository: localManifest.canonicalRepository,
        reference: localManifest.canonicalReference,
        token: process.env.GITHUB_TOKEN,
      });
  if (options.command === 'check') {
    // The canonical repository defines the template, so it cannot drift from itself.
    if (process.env.GITHUB_REPOSITORY === localManifest.canonicalRepository) {
      console.log(
        `This is ${localManifest.canonicalRepository}, the canonical copy; nothing to compare.`,
      );
      return 0;
    }
    const canonicalFiles = await readCanonicalSet(readCanonical);
    const drift = await findDrift({ canonicalFiles, readLocal: localReader(options.target) });
    if (drift.length === 0) {
      console.log(
        `All ${canonicalFiles.size} shared files match ${localManifest.canonicalRepository}.`,
      );
      return 0;
    }
    showDiff({ drift, canonicalFiles, root: options.target });
    console.log(
      `${drift.length} shared file(s) drifted. Run: node .github/scripts/web-game-template.mjs sync`,
    );
    return 1;
  }
  if (options.command === 'sync') {
    const canonicalFiles = await readCanonicalSet(readCanonical);
    writeCanonicalFiles({ canonicalFiles, target: options.target });
    console.log(`Wrote ${canonicalFiles.size} shared files into ${options.target}.`);
    return 0;
  }
  console.error(
    'Usage: web-game-template.mjs check | sync [--from <canonical checkout>] [<target>]',
  );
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
