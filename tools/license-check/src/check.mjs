import parse from 'spdx-expression-parse';

// Allowlist source: specs/m0-spikes/plan.md:10 (widened by the owner 2026-10-02).
// Ids are exact SPDX ids; no substring matching, so LGPL/AGPL never match GPL.
export const ALLOWLIST = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'MPL-2.0',
  'BlueOak-1.0.0',
  '0BSD',
  'Unlicense',
  'Python-2.0',
  'CC-BY-4.0', // data only per the allowlist; reviewers must confirm no code uses it
  'CC0-1.0', // owner ruled yes 2026-10-05 (specs/m2-design-system/plan.md R3), production deps only
];

// Walks the parsed SPDX tree: AND needs both sides allowed, OR needs either.
function nodeAllowed(node, allow) {
  if (node.conjunction === 'and') return nodeAllowed(node.left, allow) && nodeAllowed(node.right, allow);
  if (node.conjunction === 'or') return nodeAllowed(node.left, allow) || nodeAllowed(node.right, allow);
  return !node.plus && !node.exception && allow.has(node.license);
}

// Unparseable expressions (e.g. "MIT*", "UNKNOWN") are not allowed.
function expressionAllowed(expression, allow) {
  try {
    return nodeAllowed(parse(expression), allow);
  } catch {
    return false;
  }
}

// packages: { 'name@version': { licenses: string | string[] } } (license-checker output)
// Exact name@version -> reason. Only for packages whose manifest has no usable license field
// but whose shipped LICENSE file was read and is allowlisted. A new version needs a new review.
export const EXCEPTIONS = {
  'vite-plugin-rnw@0.0.11': 'no license field in package.json (checker guesses "MIT*"); LICENSE file is MIT',
};

// returns the packages whose license is outside the allowlist.
export function evaluate(packages, allowlist = ALLOWLIST, exceptions = EXCEPTIONS) {
  const allow = new Set(allowlist);
  const violations = [];
  for (const [name, info] of Object.entries(packages)) {
    if (Object.hasOwn(exceptions, name)) continue;
    const licenses = [info.licenses].flat().map((l) => String(l ?? '').trim());
    // Multiple entries in a manifest array are alternatives.
    if (!licenses.some((l) => l !== '' && expressionAllowed(l, allow))) {
      violations.push({ name, licenses });
    }
  }
  return violations;
}
