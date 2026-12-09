// Reads .github/web-game.json, the one repository-specific file of the shared web game pipeline,
// and prints its validated values as GITHUB_OUTPUT lines. Only unprivileged jobs read it: a pull
// request controls this file, so the privileged publish workflow (pages.yml) takes nothing from it.
// Values reach shell steps through env entries, never through expression interpolation, and the
// patterns below also keep a newline from forging extra GITHUB_OUTPUT lines.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const configurationPath = '.github/web-game.json';

const scriptNamePattern = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/;
const nodeVersionPattern = /^\d+(\.\d+){0,2}$/;
// process.getBuiltinModule (preview-path.cjs) and the `node --test` glob need Node 22.
const minimumNodeMajor = 22;
// Relative path segments that cannot start with a dot, so neither ".." nor a hidden directory.
const outputDirectoryPattern = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const basePathModes = ['environment', 'argument'];
const requiredScripts = ['build', 'test'];
const optionalScripts = ['coverage', 'lint', 'formatCheck'];
const topLevelKeys = ['nodeVersion', 'outputDirectory', 'basePath', 'scripts'];

function requireKnownKeys(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      throw new Error(`${where}: unknown key "${key}"; allowed keys are ${allowed.join(', ')}.`);
    }
  }
}

function requireMatch(value, pattern, where) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`${where}: ${JSON.stringify(value)} does not match ${pattern}.`);
  }
  return value;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseWebGameConfiguration(text) {
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed)) throw new Error(`${configurationPath}: expected a JSON object.`);
  requireKnownKeys(parsed, topLevelKeys, configurationPath);
  if (!basePathModes.includes(parsed.basePath)) {
    throw new Error(`basePath: expected one of ${basePathModes.join(', ')}.`);
  }
  if (!isPlainObject(parsed.scripts)) throw new Error('scripts: expected an object.');
  requireKnownKeys(parsed.scripts, [...requiredScripts, ...optionalScripts], 'scripts');
  const scripts = {};
  for (const name of requiredScripts) {
    scripts[name] = requireMatch(parsed.scripts[name], scriptNamePattern, `scripts.${name}`);
  }
  for (const name of optionalScripts) {
    const value = parsed.scripts[name];
    // null or absent turns the step off; an empty string is rejected as a likely mistake.
    scripts[name] = value == null ? '' : requireMatch(value, scriptNamePattern, `scripts.${name}`);
  }
  const nodeVersion = requireMatch(parsed.nodeVersion, nodeVersionPattern, 'nodeVersion');
  if (Number(nodeVersion.split('.')[0]) < minimumNodeMajor) {
    throw new Error(
      `nodeVersion: ${nodeVersion} is below the minimum major version ${minimumNodeMajor}.`,
    );
  }
  return {
    nodeVersion,
    outputDirectory: requireMatch(
      parsed.outputDirectory,
      outputDirectoryPattern,
      'outputDirectory',
    ),
    basePath: parsed.basePath,
    scripts,
  };
}

export function formatOutputs(configuration) {
  const outputs = {
    'node-version': configuration.nodeVersion,
    'output-directory': configuration.outputDirectory,
    'base-path': configuration.basePath,
    'build-script': configuration.scripts.build,
    'test-script': configuration.scripts.test,
    'coverage-script': configuration.scripts.coverage,
    'lint-script': configuration.scripts.lint,
    'format-check-script': configuration.scripts.formatCheck,
  };
  return Object.entries(outputs)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const path = process.argv[2] ?? configurationPath;
  process.stdout.write(formatOutputs(parseWebGameConfiguration(readFileSync(path, 'utf8'))));
}
