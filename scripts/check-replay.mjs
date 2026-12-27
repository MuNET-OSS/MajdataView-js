#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    api: { type: 'string' }, fps: { type: 'string' }, record: { type: 'string' },
    chart: { type: 'string' }, level: { type: 'string' },
    'input-only': { type: 'boolean' }, strict: { type: 'boolean' },
    'input-timestamp-judge': { type: 'string', default: 'on' },
    trace: { type: 'string' }, reference: { type: 'string' },
  },
});
const read = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

try {
  const local = values.chart !== undefined;
  const timing = values['input-timestamp-judge'];
  if (timing !== 'on' && timing !== 'off') throw Error('--input-timestamp-judge 只接受 on 或 off');
  if (local && (positionals.length || !values.record || !/^[0-6]$/.test(values.level ?? '') || values.api || values.strict)) {
    throw Error('离线重算需要 --chart <maidata> --level <0-6> --record <JSON>，不能指定成绩 ID、--api 或 --strict');
  }
  if (!local && (positionals.length !== 1 || values.level !== undefined)) {
    throw Error('pnpm replay:check <playRecordId> [--api URL] [--strict] 或 --chart <maidata> --level <0-6> --record <JSON>');
  }
  const { module: { checkOnlinePlay, replayFromInputs, decodeReplay, compareTrace } } = await runnerImport(
    fileURLToPath(new URL('./replay-check.ts', import.meta.url)), { configFile: false },
  );
  const fps = values.fps === undefined ? undefined : Number(values.fps);
  const inputTimestampJudge = timing === 'on';
  const record = values.record ? read(values.record) : undefined;
  const { report, trace } = local
    ? replayFromInputs(Number(values.level), readFileSync(values.chart, 'utf8'), decodeReplay(record), fps, inputTimestampJudge)
    : await checkOnlinePlay(
      positionals[0], values.api ?? process.env.VITE_MMFC_API_BASE ?? 'https://majdata.net/api3/api',
      fps, record, inputTimestampJudge,
    );
  const comparison = values.reference ? compareTrace(trace, read(values.reference)) : undefined;
  if (values.trace) writeFileSync(values.trace, JSON.stringify(trace), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ levelHash: trace.levelHash, ...report, comparison }, null, 2));
  const matched = local || (values.strict ? report.exactScoreMatched && report.detailMatched === true : report.scoreMatched);
  if (!matched || report.warnings || comparison?.first != null) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
