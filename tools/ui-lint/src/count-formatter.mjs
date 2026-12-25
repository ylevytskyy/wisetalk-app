// ESLint formatter for the ui lint targets: prints findings and the number of files linted,
// so a green run can be told apart from a run whose globs matched nothing.
export default function format(results) {
  const lines = [];
  for (const result of results) {
    if (result.messages.length === 0) continue;
    lines.push(result.filePath);
    for (const m of result.messages) {
      const severity = m.severity === 2 ? 'error' : 'warning';
      lines.push(`  ${m.line}:${m.column}  ${severity}  ${m.message}  ${m.ruleId ?? ''}`.trimEnd());
    }
    lines.push('');
  }
  lines.push(`ui-lint: ${results.length} ${results.length === 1 ? 'file' : 'files'} linted`);
  return lines.join('\n');
}
