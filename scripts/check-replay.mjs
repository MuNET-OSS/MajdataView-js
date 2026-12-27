#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    api: { type: 'string' }, fps: { type: 'string' }, record: { type: 'string' },
    'input-only': { type: 'boolean' }, strict: { type: 'boolean' },
    trace: { type: 'string' }, reference: { type: 'string' },
  },
});
const read = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

try {
  if (positionals.length !== 1) throw Error('pnpm replay:check <playRecordId> [--api URL] [--fps 120] [--input-only] [--strict] [--record path] [--trace path] [--reference path]');
  const { module: { checkOnlinePlay, compareTrace } } = await runnerImport(
    fileURLToPath(new URL('./replay-check.ts', import.meta.url)), { configFile: false },
  );
  const { report, trace } = await checkOnlinePlay(
    positionals[0], values.api ?? process.env.VITE_MMFC_API_BASE ?? 'https://majdata.net/api3/api',
    values.fps === undefined ? undefined : Number(values.fps), values.record ? read(values.record) : undefined, values['input-only'],
  );
  const comparison = values.reference ? compareTrace(trace, read(values.reference)) : undefined;
  if (values.trace) writeFileSync(values.trace, JSON.stringify(trace), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ ...report, comparison }, null, 2));
  const matched = values.strict ? report.exactScoreMatched && report.detailMatched === true : report.scoreMatched;
  if (!matched || report.warnings || comparison?.first != null) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
