import { appendFile, readFile } from 'node:fs/promises';
import { compareSearchReports } from '../benchmarks/compare-search.js';

try {
  const args = process.argv.slice(2);
  if (args.length !== 2) throw new Error('Usage: npm run compare:search -- before.json after.json');
  const [before, after] = await Promise.all(args.map(async path => JSON.parse(await readFile(path, 'utf8'))));
  const comparison = compareSearchReports(before, after);
  console.log(JSON.stringify(comparison, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const percent = value => (100 * value).toFixed(2) + '%';
    const lines = ['## Search relevance (' + comparison.queries + ' queries)', '',
      '| Metric | Baseline | Current |', '|---|---:|---:|'];
    for (const key of ['hitAt1', 'meanReciprocalRankAt5', 'recallAt5', 'noAnswerFalsePositiveRate']) {
      lines.push('| ' + [key, percent(before[key]), percent(after[key])].join(' | ') + ' |');
    }
    for (const key of ['regressions', 'improvements']) {
      lines.push('', '### ' + comparison[key].length + ' ' + key, '');
      for (const row of comparison[key]) {
        lines.push('    ' + JSON.stringify([row.query, row.filters, row.beforeTop5, row.afterTop5]));
      }
    }
    await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }
  if (comparison.regressions.length) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
