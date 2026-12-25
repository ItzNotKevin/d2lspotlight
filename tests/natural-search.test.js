import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPlan, matchesOperators } from '../src/search/operators.js';
import { combineSearch } from '../src/search/results.js';

const now = new Date(2027, 0, 6, 12);
const plan = rawQuery => ({ ...searchPlan(rawQuery, now), rawQuery });
test('relative dates span local Monday boundaries and named months roll back a year', () => {
  const { constraints, query } = plan("last week's cs246 slides");
  assert.equal(query, 'cs246 slides');
  assert.equal(constraints.since, +new Date(2026, 11, 28));
  assert.equal(constraints.until, +new Date(2027, 0, 4));
  assert.ok(matchesOperators({ modifiedAt: constraints.since }, constraints));
  assert.ok(!matchesOperators({ modifiedAt: constraints.until }, constraints));
  assert.ok(!matchesOperators({}, constraints));
  assert.equal(plan('notes from September').constraints.since, +new Date(2026, 8, 1));
  assert.equal(plan('notes in September 2025').constraints.until, +new Date(2025, 9, 1));
});
test('source, exclusion and instructor phrases preserve quoted searches and explicit operators', () => {
  const resources = [{ id: 'a', title: 'A3', source: 'Piazza' }, { id: 'b', title: 'A3 solutions', source: 'LEARN', instructor: 'Dr Jane Smith' }];
  assert.deepEqual(combineSearch(resources, plan('piazza posts about a3')), [resources[0]]);
  assert.deepEqual(combineSearch(resources, plan('everything except solutions')), [resources[0]]);
  assert.deepEqual(combineSearch(resources, plan('notes by prof smith')), [resources[1]]);
  assert.equal(plan('from:learn piazza posts about a3').constraints.source, 'learn');
  assert.equal(plan('"last week"').constraints.since, undefined);
  assert.equal(plan('"piazza posts"').constraints.source, undefined);
});
