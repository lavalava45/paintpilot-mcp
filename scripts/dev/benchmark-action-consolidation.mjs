// Reproducible A/B benchmark of frozen production function bodies. No working
// tree checkout, server startup, Photoshop mutation or timing mocks in the
// compiler measurement. The UXP fixture measures calls, not native latency.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

const dir = path.resolve(process.argv[2] ?? '_local-backups/stage3-performance-20261204');
const versions = ['head', 'before', 'after'];
const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function body(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, `Missing function boundary: ${start}`);
  return source.slice(a, b);
}
function compiler(version, metrics = null) {
  const source = read(`${version}-compiler.ts`);
  const text = body(source, 'function text(value:', '\n}'+ '\n') + '\n}';
  let code = body(source, 'function mergeableActionCollectionKey(', '\nfunction bindActionToLayer(')
    .replace('export function consolidateCompatibleActions', 'function consolidateCompatibleActions');
  if (metrics && version !== 'after') {
    const compare = 'stableComparableArgs(previousArgs, key)';
    const concat = 'previousArgs[key] = [...previousArgs[key] as unknown[], ...args[key] as unknown[]];';
    assert(code.includes(compare) && code.includes(concat));
    code = code.replace(compare, `(countAccumulated(previousArgs[key], 'compare'), ${compare})`)
      .replace(concat, `countAccumulated(previousArgs[key], 'concat'); ${concat}`);
  }
  const clone = value => {
    if (metrics) {
      metrics.cloneCalls++;
      const args = value?.args ?? value;
      const collection = Array.isArray(args) ? args : args?.strokes ?? args?.dabs ?? args?.regions;
      if (Array.isArray(collection)) for (const mark of collection) {
        metrics.clonedMarks++;
        metrics.clonedPoints += mark.points?.length ?? mark.contours?.reduce((n, c) => n + c.points.length, 0) ?? 1;
        if (metrics.seen.has(mark.id)) metrics.repeatedClonedMarks++;
        metrics.seen.add(mark.id);
      }
    }
    return structuredClone(value);
  };
  const countAccumulated = (marks, kind) => { metrics[kind === 'compare' ? 'accumulatedCompareMarks' : 'accumulatedConcatRefs'] += marks.length; };
  // Pass the original native clone in timed runs (no counting wrapper).
  return new Function('structuredClone', 'countAccumulated', compile(text + '\n' + code) + '\nreturn consolidateCompatibleActions;')(
    metrics ? clone : structuredClone, countAccumulated);
}
const scenarios = [
  ...[4, 32, 128, 512, 1024].map(n => ({ name: `dabs-${n}x1`, key: 'dabs', n, size: 1, points: 1 })),
  { name: 'dabs-10x500', key: 'dabs', n: 10, size: 500, points: 1 },
  { name: 'dabs-12x500-cap', key: 'dabs', n: 12, size: 500, points: 1 },
  { name: 'strokes-10x25x32', key: 'strokes', n: 10, size: 25, points: 32 },
  { name: 'regions-8x4x32', key: 'regions', n: 8, size: 4, points: 32 },
  { name: 'incompatible-128x16-top', key: 'dabs', n: 128, size: 16, points: 1, mismatch: 'top' },
  { name: 'incompatible-128x16-nested', key: 'dabs', n: 128, size: 16, points: 1, mismatch: 'nested' },
];
function inputFor(s) {
  return Array.from({ length: s.n }, (_, i) => ({
    id: `action-${i}`, tool: `photoshop_paint_${s.key}`, method_id: 'benchmark', edge_boundary_ids: ['edge'],
    args: { layer_id: 9, opacity: s.mismatch === 'top' ? 50 + i % 2 : 50,
      clip_bounds: { left: s.mismatch === 'nested' ? i % 2 : 0, top: 0, right: 100, bottom: 100 },
      settings: { brush: { diameter: 4, flow: 80 }, layers: [1, 2] },
      [s.key]: Array.from({ length: s.size }, (_, j) => {
        const id = `mark-${i}-${j}`, color = { red: 40, green: 60, blue: 80 };
        const points = Array.from({ length: s.points }, (_, k) => ({ x: (j + k) % 90, y: (i + k) % 90 }));
        return s.key === 'dabs' ? { id, ...points[0], size: 4, opacity: 50, color }
          : s.key === 'strokes' ? { id, points, size: 4, opacity: 50, color }
            : { id, layerId: 9, contours: [{ points }], opacity: 50, color };
      }) },
  }));
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rounds = 7;
function sample(fn, input, iterations) {
  let sink = 0;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) sink += fn(input).length;
  const ms = (performance.now() - start) / iterations;
  assert(sink > 0);
  return ms;
}
const result = { node: process.version, cpu: os.cpus()[0]?.model, platform: os.platform(), rounds,
  warmup: '3 single executions, adaptive 20ms batch calibration, 7 rotated-order samples; GC not forced',
  sourceHashes: Object.fromEntries(fs.readdirSync(dir).filter(n => /\.(ts|js)$/.test(n)).map(n => [n, createHash('sha256').update(fs.readFileSync(path.join(dir,n))).digest('hex')])),
  compiler: [], photoshopCalls: [] };
for (const s of scenarios) {
  const input = inputFor(s), original = structuredClone(input);
  const fns = Object.fromEntries(versions.map(v => [v, compiler(v)]));
  const outputs = Object.fromEntries(versions.map(v => [v, fns[v](input)]));
  assert.deepEqual(outputs.before, outputs.after);
  assert.deepEqual(input, original);
  const metrics = {}, times = {}, eligible = [];
  for (const v of versions) {
    const m = { cloneCalls: 0, clonedMarks: 0, clonedPoints: 0, repeatedClonedMarks: 0, accumulatedCompareMarks: 0, accumulatedConcatRefs: 0, seen: new Set() };
    assert.deepEqual(compiler(v, m)(input), outputs[v]);
    delete m.seen;
    metrics[v] = { ...m, outputActions: outputs[v].length };
    if (JSON.stringify(outputs[v]) !== JSON.stringify(outputs.after)) continue;
    const warm = Array.from({ length: 3 }, () => sample(fns[v], input, 1));
    times[v] = { iterations: Math.max(1, Math.min(500, Math.ceil(20 / Math.max(0.001, median(warm))))), samplesMs: [] };
    sample(fns[v], input, times[v].iterations); // warm the calibrated loop
    eligible.push(v);
  }
  for (let r = 0; r < rounds; r++) for (let j = 0; j < eligible.length; j++) {
    const v = eligible[(r + j) % eligible.length];
    times[v].samplesMs.push(sample(fns[v], input, times[v].iterations));
  }
  for (const time of Object.values(times)) Object.assign(time, { medianMs: median(time.samplesMs), minMs: Math.min(...time.samplesMs), maxMs: Math.max(...time.samplesMs) });
  assert.deepEqual(input, original);
  const row = { ...s, inputMarks: s.n * s.size, metrics, times };
  result.compiler.push(row);
  console.log(JSON.stringify({ scenario: s.name, marks: row.inputMarks, before: metrics.before, after: metrics.after,
    beforeMs: times.before.medianMs, afterMs: times.after.medianMs, headMs: times.head?.medianMs ?? null }));
}
// Extract the existing instrumented test harness, executing the actual UXP
// implementation from each snapshot. DOM and brush helper internals are mocked.
const fixtureSource = body(read('region-fixture.ts'), 'function regionFixture(', '\nit.each');
const createFixture = new Function('source', 'runInNewContext', compile(fixtureSource) + '\nreturn regionFixture;');
for (const v of versions) {
  const fixture = createFixture(read(`${v}-uxp.js`).replace(/\npollLoop\(\);\s*$/, '\n'), vm.runInNewContext);
  for (const [name, seq] of [
    ['one-active', [[9, 'outline']]], ['one-inactive', [[17, 'outline']]],
    ['32-active', Array.from({length: 32}, () => [9, 'outline'])],
    ['layer-transitions', [[17,'outline'],[17,'outline'],[9,'outline'],[17,'outline']]],
    ['mixed', [[9,'fill'],[17,'outline'],[17,'fill'],[9,'outline'],[9,'fill']]],
  ]) {
    const f = fixture('', false, false, seq.map(([layerId, render_mode]) => ({ layerId, render_mode })));
    const response = await f.run();
    assert(response.ok && response.painted_regions.length === seq.length);
    const lastMark = Math.max(...f.events.map((e,i) => /^(stroke:|fill:)/.test(e) ? i : -1));
    const drawSelects = f.events.slice(0,lastMark+1).filter(e => e.startsWith('select:')).length;
    const layerSelects = f.batchCalls.filter(b => b.includes('select:layer')).length;
    const row = { version: v, name, batchPlay: f.batchCalls.length, layerSelects, drawSelects, restoreSelects: layerSelects-drawSelects };
    result.photoshopCalls.push(row);
    console.log(JSON.stringify(row));
  }
}
fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`Results: ${path.join(dir, 'results.json')}`);
