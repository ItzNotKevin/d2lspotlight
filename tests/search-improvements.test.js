import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPlan } from '../src/search/operators.js';
import { combineSearch } from '../src/search/results.js';
import { searchPdfPages } from '../src/search/pdf/core.js';
import { searchStress } from '../benchmarks/search-stress.js';
import { evaluateSearch, validateSearchEvaluation } from '../benchmarks/search-evaluation.js';

const notes = { id: 'a', type: 'PDF', source: 'LEARN', course: 'CS246', path: 'Week_05',
  title: 'Binary search', modifiedAt: '2026-10-03', pdfUrl: 'https://learn.uwaterloo.ca/content/a.pdf',
  url: 'https://learn.uwaterloo.ca/content/a' };
const options = rawQuery => ({ rawQuery, ...searchPlan(rawQuery) });

test('operators intersect existing scope, including filter-only searches and semantic results', () => {
  const items = [notes, { ...notes, id: 'b', title: 'Binary tree search' },
    { ...notes, id: 'c', title: 'Binary search solutions' }, { ...notes, id: 'd', path: 'Week 15' }];
  const query = options('cs246 "binary search" -solutions week:5 from:learn type:pdf after:2026-10-02');
  assert.equal(query.query, 'cs246 binary search');
  assert.deepEqual(combineSearch(items, query, items.map(({ id }) => ({ id, score: .99 }))), [notes]);
  assert.deepEqual(combineSearch(items, { ...query, source: 'Piazza' }), []);
  assert.deepEqual(combineSearch(items, options('from:piazza')), []);
  assert.deepEqual(combineSearch(items, options('after:2026-10-04')), []);
  assert.equal(searchPlan('C++ type:unknown after:2026-02-31').query, 'C++ type:unknown after:2026-02-31');
});

test('page constraints run before the per-document limit and cannot be bypassed by semantic matches', () => {
  const plan = options('"hash table" -solutions');
  const pages = ['hash table solutions', 'hash function table', 'hash table'].map((text, i) => ({ text, page: i + 1 }));
  const matches = searchPdfPages(notes, pages, plan.query, 1, plan.constraints);
  assert.deepEqual(matches.map(item => item.page), [3]);
  assert.deepEqual(combineSearch([notes], plan, [], [], [{ ...notes, passageText: pages[1].text }]), []);
});

test('short swaps require corroboration and snippets follow compact evidence', () => {
  const pages = [{ page: 1, text: 'Hash ' + 'other text '.repeat(60) + 'collisions' },
    { page: 2, text: 'Hash ' + 'other text '.repeat(60) + 'Hash bucket collisions' }];
  const [best] = searchPdfPages(notes, pages, 'hahs collisions');
  assert.equal(best.page, 2);
  assert.match(best.snippet, /Hash bucket collisions/);
  assert.deepEqual(searchPdfPages(notes, pages, 'hahs'), []);
});

test('repeated selections break ties only for the same query and respect date order', () => {
  const items = [notes, { ...notes, id: 'b', modifiedAt: '2026-09-01' }];
  const choose = (query, count, semantic = []) => combineSearch(items, {
    ...options(query), searches: [{ query: 'binary', resourceId: 'b', count }],
  }, semantic)[0].id;
  assert.equal(choose('binary', 1), 'a');
  assert.equal(choose('binary', 2), 'b');
  assert.equal(choose('binary', 3, items.map(({ id }) => ({ id, score: .9 }))), 'b');
  assert.equal(choose('search', 3), 'a');
  assert.equal(choose('latest binary', 3), 'a');
});

test('page scoring distinguishes a right document from a wrong page', async () => {
  const stress = searchStress();
  validateSearchEvaluation(stress);
  assert.equal(new Set(stress.queries.map(query => query.text)).size, 320);
  const data = { resources: [notes], documents: [{ resourceId: 'a', pages: [
    { page: 1, text: 'Hash table' }, { page: 2, text: 'Hash function and table' }] }],
    queries: [{ text: 'type:pdf hash table', relevant: ['a'], page: 2 }] };
  const result = await evaluateSearch(data, { embed: async () => [0, 0] });
  assert.equal(result.hitAt1, 1);
  assert.equal(result.pageHitAt1, 0);
  assert.equal(result.rows[0].actualPage, 1);
  assert.ok(result.p95Ms >= result.p50Ms);
});
