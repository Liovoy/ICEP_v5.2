'use strict';

/**
 * Run with Node.js 18 or newer. The default input is the HTML in this folder.
 * Usage: node ICEP_Software_Verification.cjs [platform.html] > new_results.json
 * This verifies simulation outputs and quiz mechanics using a small DOM stub.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function seedRandom(initialState) {
  let state = initialState >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function loadPlatform(file) {
  const html = fs.readFileSync(file, 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'Platform must contain its inline script');
  const elements = new Map();
  const getElement = id => {
    if (!elements.has(id)) {
      elements.set(id, {value: '', style: {}, textContent: '', innerHTML: '', disabled: false});
    }
    return elements.get(id);
  };
  const math = Object.create(Math);
  const context = vm.createContext({
    Math: math,
    document: {getElementById: getElement, querySelectorAll: () => []},
    setTimeout: callback => callback()
  });
  const run = code => vm.runInContext(code, context);
  run(script.replace(/\binit\(\);\s*$/, ''));
  run('onPidChange = () => {}; drawPlot = () => {}; drawRadar = () => {}; drawDimBars = () => {};');
  return {run, getElement, seed: value => { math.random = seedRandom(value); }};
}

async function main() {
  const file = process.argv[2] || path.join(__dirname, 'ICEP_v5.2.html');
  const {run, getElement, seed} = loadPlatform(file);
  const cases = [
    ['Uncontrolled', [0, 0, 0], 0],
    ['P only', [18, 0, 0], 0],
    ['PI', [18, 6, 0], 0],
    ['Full PID', [18, 3, 6], 0],
    ['Excess integral', [12, 10, 3], 0],
    ['PD, disturbed', [18, 0, 6], 2],
    ['PID, disturbed', [18, 3, 6], 2],
    ['Reference PID for GA', [18, 3, 6], 1.2]
  ].map(([name, gains, disturbance]) => ({
    name, gains, disturbance,
    ...run(`pendulumMetrics(simulatePendulum(${JSON.stringify(gains)},${disturbance}))`)
  }));
  assert.ok(Math.abs(cases[3].firstEntry - 0.948) < 1e-9);
  assert.ok(Math.abs(cases[3].persistentEntry - 2.732) < 1e-9);
  assert.ok(Math.abs(cases[5].terminalAngle - 14.89054) < 1e-4);
  assert.ok(Math.abs(cases[6].terminalAngle - 0.00573) < 1e-4);

  const margins = run('margins({num:[1],den:[1,3,2,0]})');
  assert.ok(Math.abs(margins.pc - Math.sqrt(2)) < 1e-5);
  assert.ok(Math.abs(margins.gm - 6) < 1e-3);
  const routh = [
    [[1, 6, 11, 6], 0, 'asymptotically stable'],
    [[1, 1, 0, 1], 2, 'unstable'],
    [[1, 0, 8.19, 6], 2, 'unstable'],
    [[1, 1, 1, 1], 0, 'boundary'],
    [[1, 3, 2, 0], 0, 'boundary']
  ].map(([coefficients, expectedCount, expectedStatus]) => {
    const result = run(`routh(${JSON.stringify(coefficients)})`);
    const status = result.stable ? 'asymptotically stable' : result.marginal ? 'boundary' : 'unstable';
    assert.equal(result.changes, expectedCount);
    assert.equal(status, expectedStatus);
    return {coefficients, rightHalfPlaneRoots: result.changes, status};
  });
  const pidBoundary = run('stabilityInfo([12,3*(12-9.81),3])');
  assert.equal(pidBoundary.ok, false);

  const items = run('BANK');
  assert.equal(items.length, 100);
  assert.ok(items.every(item => new Set(item.o).size === 4 && item.o.length === 4 && item.a >= 0 && item.a < 4));
  assert.equal(items[2].o[3], '3');
  seed(20261222);
  const forms = 1000;
  for (let trial = 0; trial < forms; trial++) {
    const sampled = run('startTest(); quizQ');
    assert.equal(sampled.length, 10);
    assert.equal(new Set(sampled).size, 10);
    for (let dimension = 0; dimension < 5; dimension++) {
      assert.equal(sampled.filter(item => item.d === dimension).length, 2);
    }
  }
  const grades = [[75, 100, 90, '优秀'], [100, 50, 70, '良好'],
                  [0, 100, 60, '合格'], [70, 50, 58, '不合格']];
  for (const [self, test, score, label] of grades) {
    run(`selfScores=Array(5).fill(${self}); testScores=Array(5).fill(${test}); selfDone=true; testDone=true; maybeFinalize();`);
    assert.ok(getElement('m6-report').innerHTML.includes(score.toFixed(1)));
    assert.equal(run(`gradeOf(${score} / 100).t`), label);
  }

  const referenceCost = run('pidScore([18,3,6])');
  const ga = [];
  for (let value = 1; value <= 12; value++) {
    seed(value);
    await run("gaTuneAndRender(document.getElementById('m5-gabtn'))");
    const output = run(`({
      gains:getPid(), history:gaHistory.slice(), appliedCost:pidScore(getPid()),
      metrics:pendulumMetrics(simulatePendulum(getPid(),getDist()))
    })`);
    assert.equal(output.history.length, 40);
    assert.equal(getElement('m5-gabtn').disabled, false);
    assert.ok(output.gains.every(gain => Number.isInteger(2 * gain)));
    assert.equal(output.history[39], output.appliedCost);
    assert.ok(output.history.every((cost, i, history) => i === 0 || cost <= history[i - 1]));
    ga.push({seed: value, ...output});
  }

  console.log(JSON.stringify({
    platform: path.basename(file), rng: '32-bit LCG (1664525 * state + 1013904223) mod 2^32',
    cases, margins, routh, pidBoundary, quiz: {items: items.length, forms, seed: 20261222, gradeThresholds: grades},
    referenceCost, ga
  }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
