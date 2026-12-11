#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { EvidenceReconciliationSession, LocalEvidenceVault, compareBatchHandovers, diffReports, queryReconciliationChange } from './index.js';

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeOutput(path, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (path) writeFileSync(path, text, 'utf8');
  else process.stdout.write(text);
}

function unwrapReport(value) {
  return value?.report?.schemaVersion === 'topic-ore-reconciliation/v1' ? value.report : value;
}

function toleranceFromFlags(flags, source = {}) {
  return {
    atol: Number(flags.atol ?? source.atol ?? 1e-12),
    rtol: Number(flags.rtol ?? source.rtol ?? 1e-12),
  };
}

function commandRun(flags) {
  if (!flags.input) throw new Error('Usage: reconcile run --input bundle.json [--output out.json] [--vault local-dir]');
  const bundle = readJson(flags.input);
  const sessionInput = bundle.input ?? bundle;
  const options = {
    ...(bundle.options ?? {}),
    tolerance: toleranceFromFlags(flags, bundle.options?.tolerance),
  };
  if (flags['generated-at']) options.generatedAt = flags['generated-at'];
  if (flags.vault) options.vault = new LocalEvidenceVault(flags.vault);
  const session = new EvidenceReconciliationSession(sessionInput, options);
  for (const batch of bundle.batches ?? []) {
    session.ingest(batch.events ?? [], { batchId: batch.id ?? batch.batchId });
  }
  const report = session.getReport();
  const output = flags['report-only']
    ? report
    : { report, batches: session.batches, rejections: session.rejections };
  writeOutput(flags.output, output);
  return { report, session };
}

function commandCompare(flags) {
  if (!flags.input) throw new Error('Usage: reconcile compare --input handovers.json [--output out.json]');
  const payload = readJson(flags.input);
  const baseInput = payload.base ?? payload.input;
  const handovers = payload.handovers ?? [];
  const options = {
    ...(payload.options ?? {}),
    tolerance: toleranceFromFlags(flags, payload.options?.tolerance),
  };
  const result = compareBatchHandovers(baseInput, handovers, options);
  writeOutput(flags.output, result);
  if (!result.equivalent) process.exitCode = 2;
  return result;
}

function commandDiff(flags) {
  if (!flags.before || !flags.after) throw new Error('Usage: reconcile diff --before before.json --after after.json [--output diff.json]');
  const before = unwrapReport(readJson(flags.before));
  const after = unwrapReport(readJson(flags.after));
  const result = diffReports(before, after);
  writeOutput(flags.output, result);
  return result;
}

function commandQueryDiff(flags) {
  if (!flags.diff) throw new Error('Usage: reconcile query-diff --diff diff.json [--training id] [--topic n] [--word term] [--word-index n]');
  const diff = readJson(flags.diff);
  const vocabulary = flags.vocabulary
    ? readJson(flags.vocabulary)
    : flags.report
      ? unwrapReport(readJson(flags.report)).vocabulary
      : (diff.vocabulary ?? null);
  const query = {};
  if (flags.training) query.trainingId = flags.training;
  if (flags.topic !== undefined) query.topic = Number(flags.topic);
  if (flags.word !== undefined) query.word = flags.word;
  if (flags['word-index'] !== undefined) query.wordIndex = Number(flags['word-index']);
  const result = queryReconciliationChange(diff, query, vocabulary);
  writeOutput(flags.output, result);
  return result;
}

function main() {
  const { flags, positional } = parseFlags(process.argv.slice(2));
  const command = positional[0] ?? 'run';
  if (flags.help || command === 'help') {
    process.stdout.write(`Topic Ore reconciliation CLI

Commands:
  run         --input bundle.json [--output report-envelope.json] [--vault dir] [--report-only]
  compare     --input handovers.json [--output comparison.json]
  diff        --before report-before.json --after report-after.json [--output diff.json]
  query-diff  --diff diff.json [--report final-report.json] [--training id] [--topic n] [--word term] [--word-index n] [--output query.json]

Common numeric flags: --atol 1e-12 --rtol 1e-12 --generated-at 2026-...
`);
    return;
  }
  if (command === 'run') commandRun(flags);
  else if (command === 'compare') commandCompare(flags);
  else if (command === 'diff') commandDiff(flags);
  else if (command === 'query-diff') commandQueryDiff(flags);
  else throw new Error(`Unknown command: ${command}`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`reconcile CLI failed: ${error.message}\n`);
  process.exit(1);
}
