/** Filters checks by a comma-separated SMOKE_ONLY value; throws on a name that matches no check. */
export function selectChecks(checks, only) {
  if (!only) return checks;
  const wanted = only.split(',').map((s) => s.trim()).filter(Boolean);
  const known = checks.map(([name]) => name);
  const unknown = wanted.filter((n) => !known.includes(n));
  if (unknown.length || !wanted.length) {
    throw new Error(`SMOKE_ONLY names unknown check(s): ${unknown.join(', ') || '(empty)'}; known: ${known.join(', ')}`);
  }
  return checks.filter(([name]) => wanted.includes(name));
}
