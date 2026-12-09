// Shared by the unprivileged build workflow (to choose the Vite base) and the privileged publish
// workflow (to choose where to write), so the two can never disagree about a preview location.
// The publish side re-derives paths with these functions and never reads one from an artifact.
// getBuiltinModule instead of require: the TypeScript repositories lint this file with
// @typescript-eslint/no-require-imports, and github-script cannot import an ES module file.
const { createHash } = process.getBuiltinModule('node:crypto');

function pullRequestPreviewPath(number) {
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`Invalid pull request number: ${number}`);
  }
  return `pr-preview/pr-${number}`;
}

// Hashes distinguish names such as fix/mobile and fix-mobile.
function branchPreviewPath(branchName) {
  const slug = branchName.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 48);
  const hash = createHash('sha256').update(branchName).digest('hex').slice(0, 12);
  return `branch-preview/${slug}-${hash}`;
}

module.exports = { pullRequestPreviewPath, branchPreviewPath };
