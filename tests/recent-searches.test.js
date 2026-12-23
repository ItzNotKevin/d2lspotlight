import test from 'node:test';
import assert from 'node:assert/strict';
import { createIndexStore, recentSearches } from '../src/learn/cache.js';

test('only opened results save queries, scoped to the current account', async () => {
  const data = {};
  const store = createIndexStore({ get: async () => data, set: async value => Object.assign(data, value) });
  const accountId = 'one';
  const { generation } = await store('begin', { accountId });
  await store('commit', { accountId, generation, courses: [], resources: [{ id: 'a' }], failedCourses: [] });
  const open = (query, id = 'a') => store('opened', { accountId, id, query });
  await open('unknown', 'missing');
  await open(' ');
  await open('x'.repeat(257));
  assert.deepEqual((await store('read')).searches, []);
  for (let i = 0; i < 12; i++) await open('notes ' + i);
  const saved = await open(' NOTES   3 ');
  assert.equal(saved.searches.length, 10);
  assert.equal(saved.searches[0].resourceId, 'a');
  assert.equal(saved.searches[0].count, 2);
  assert.equal(saved.searches[0].query, 'NOTES 3');
  assert.equal((await store('remove-search', { accountId, query: 'notes 3' })).searches.length, 9);
  assert.deepEqual((await store('remove-search', { accountId, query: null })).searches, []);
  await open('private');
  assert.deepEqual((await store('begin', { accountId: 'two' })).searches, []);
  assert.deepEqual((await open('stale')).searches, []);
});

test('merge sources by recency and deduplicate across indexes', () => {
  const result = recentSearches([{ query: 'One', time: 1 }], [{ query: 'one', time: 3 }, { query: 'two', time: 2 }]);
  assert.deepEqual(result.map(item => item.query), ['one', 'two']);
});
