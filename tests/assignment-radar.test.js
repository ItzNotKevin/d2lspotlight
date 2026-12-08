import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileAssignments, suggestAssignmentResources, visibleAssignments } from '../src/assignments/core.js';
import { previewAssignments, previewCourses, previewResources } from '../src/assignments/preview.js';
import { createLearnClient } from '../src/learn/client.js';
import { refreshCourses } from '../src/learn/sync.js';
import { updatePacks } from '../src/packs/core.js';

const now = new Date(2026, 11, 8, 12);
const seed = previewAssignments([], now);

test('radar supports upcoming, calendar-week deadlines and exact assignment aliases', () => {
  const nextWeek = new Date(2026, 11, 14);
  const sunday = new Date(2026, 11, 13, 23);
  const items = [...seed, { ...seed[0], id: 'next', dueAt: +nextWeek },
    { ...seed[0], id: 'sunday', dueAt: +sunday }, { ...seed[0], id: 'done', completed: true }];
  assert.deepEqual(visibleAssignments(items, previewCourses, 'due this week', '', now).map(x => x.id), [...seed.map(x => x.id), 'sunday']);
  assert.deepEqual(visibleAssignments(items, previewCourses, 'due this week', '246', new Date(2026, 11, 13, 12)).map(x => x.id), ['sunday']);
  assert.deepEqual(visibleAssignments(seed, previewCourses, 'cs246 hw2', '', now), [seed[0]]);
  assert.deepEqual(visibleAssignments(seed, previewCourses, 'cs246 a12', '', now), []);
});

test('snapshot refresh compares normalized values and keeps the last change on a no-op refresh', () => {
  const refreshed = previewAssignments(seed, now);
  assert.equal(refreshed[0].change.previousDueAt, seed[0].dueAt);
  assert.equal(refreshed[1].change, null);
  assert.deepEqual(previewAssignments(refreshed, now)[0].change, refreshed[0].change);
  const row = { ActivityType: 3, OrgUnitId: '246', ItemId: 1, ItemName: 'Assignment 2',
    DueDate: new Date(seed[0].dueAt).toISOString(), ItemUrl: 'https://outside.test/path' };
  assert.equal(reconcileAssignments([row, row, { ...row, IsExempt: true }], '246', seed, +now).length, 1);
  assert.equal(reconcileAssignments([row], '246', seed, +now)[0].url, seed[0].url);
  assert.throws(() => reconcileAssignments([row, { ...row, DueDate: null }], '246', seed, +now), /conflicting/);
});

test('draft uses same-course evidence, excludes A12, and can be saved only once', () => {
  const suggestions = suggestAssignmentResources(seed[0], [...previewResources, { ...previewResources[1], id: 'other', courseId: '239' }], seed);
  assert.deepEqual(suggestions.map(({ resource, section }) => [resource.id, section]), [['spec', 'Instructions'], ['post', 'Clarifications']]);
  const action = { type: 'save-draft', id: seed[0].id, name: seed[0].title, courseId: '246', suggestions };
  const saved = updatePacks([], action);
  assert.equal(saved[0].items.length, 2);
  assert.throws(() => updatePacks(saved, action), /already/);
});

test('scheduled requests follow only same-course continuations', async () => {
  const route = '/d2l/api/le/1.82/246/content/myItems/';
  const calls = [];
  const request = async path => {
    calls.push(path);
    return Response.json(path === route
      ? { Objects: [1], Next: 'https://learn.uwaterloo.ca' + route + '?bookmark=one' }
      : { Objects: [2], Next: null });
  };
  assert.deepEqual(await createLearnClient({ fetchImpl: request }).loadScheduledItems('1.82', { id: '246' }), [1, 2]);
  assert.deepEqual(calls, [route, route + '?bookmark=one']);
  const unsafe = createLearnClient({ fetchImpl: async () => Response.json({ Objects: [], Next: 'https://other.test' + route }) });
  await assert.rejects(() => unsafe.loadScheduledItems('1.82', { id: '246' }), { code: 'PAGING' });
});

test('failed assignment fetch preserves stale dates only for the same account and accessible courses', async () => {
  const client = { loadCourse: async () => ({ Modules: [] }), loadScheduledItems: async () => { throw new Error('offline'); } };
  const previous = { accountId: 'one', assignments: seed, resources: [] };
  const session = { accountId: 'one', courses: [previewCourses[0]], le: '1.82' };
  const signal = new AbortController().signal;
  const result = await refreshCourses({ client, session, previous, signal });
  assert.deepEqual(result.assignments, [{ ...seed[0], stale: true }]);
  assert.deepEqual(result.failedAssignmentCourses, ['246']);
  assert.deepEqual(result.failedCourses, []);
  assert.deepEqual((await refreshCourses({ client, session: { ...session, accountId: 'two' }, previous, signal })).assignments, []);
});
