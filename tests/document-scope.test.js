import test from 'node:test';
import assert from 'node:assert/strict';
import { filterResources, searchResources } from '../src/learn/search.js';
import { hybridSearch } from '../src/search/hybrid.js';
import { pdfRevision } from '../src/search/pdf/core.js';
import { searchPdfCache } from '../src/search/pdf/background.js';
import { indexingCandidates } from '../src/search/pdf/scope.js';
const resources = ['one', 'two'].map(id => ({ id, title: 'Course notes', course: 'CS246', courseId: '246', source: 'LEARN', type: 'PDF', pdfUrl: `https://learn.uwaterloo.ca/content/${id}.pdf`, url: `https://learn.uwaterloo.ca/content/${id}.pdf` }));

test('document scope separates files in the same course and also recognizes passage parents', () => {
  assert.deepEqual(filterResources(resources, { documentId: 'one' }).map(item => item.id), ['one']);
  assert.deepEqual(filterResources([...resources, { ...resources[0], id: 'one:page:2', resourceId: 'one' }], { documentId: 'one' }).map(item => item.id), ['one', 'one:page:2']);
  assert.deepEqual(filterResources(resources, { documentId: 'missing' }), []);
  assert.deepEqual(filterResources(resources, { documentId: 'one', source: 'Piazza' }), []);
});

test('keyword and metadata meaning matches obey the same document scope', () => {
  assert.deepEqual(searchResources(resources, { query: 'course notes', documentId: 'one' }).map(item => item.id), ['one']);
  assert.deepEqual(hybridSearch(resources, { query: 'textbook', documentId: 'one' }, resources.map(item => ({ id: item.id, score: .8 }))).map(item => item.id), ['one']);
});

test('document text search retains physical page links and cannot escape to another file', async () => {
  const documents = resources.map(resource => ({ id: resource.id, accountId: 'A', revision: pdfRevision(resource), pages: [{ page: 3, text: 'A permutation is an ordered arrangement.' }] }));
  const matches = await searchPdfCache({ all: async () => documents }, { accountId: 'A', resources, history: {} }, 'permutation', { documentId: 'two' });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].resourceId, 'two');
  assert.equal(matches[0].url, `${resources[1].pdfUrl}#page=3`);
});

test('follow-search indexing can focus one document while explicit course selections keep their scope', () => {
  const index = { resources };
  assert.deepEqual(indexingCandidates(index, { documentId: 'one' }, null).map(item => item.id), ['one']);
  assert.deepEqual(indexingCandidates(index, { documentId: 'one' }, ['246']).map(item => item.id), ['one', 'two']);
});

test('narrow searches read only eligible keys and reject stale or foreign text', async () => {
  const index = { resources, accountId: 'A' };
  const reads = [];
  const document = { id: 'two', accountId: 'A', revision: pdfRevision(resources[1]), pages: [{ page: 2, text: 'permutation' }] };
  const cache = { getMany: async ids => { reads.push(ids); return [document]; } };
  for (const query of ['cs246', 'cs245 permutation']) {
    assert.deepEqual(await searchPdfCache(cache, index, query), []);
  }
  assert.deepEqual(reads, []);
  const search = () => searchPdfCache(cache, index, 'permutation', { documentId: 'two' });
  assert.equal((await search())[0].pdfPage, 2);
  assert.deepEqual(reads, [['two']]);
  document.accountId = 'B';
  assert.deepEqual(await search(), []);
  document.accountId = 'A';
  document.revision = 'old';
  assert.deepEqual(await search(), []);
});

test('the active course goes first within an explicit indexing selection', () => {
  const index = { resources: [...resources, { ...resources[0], id: 'three', courseId: '230' }] };
  const ids = selection => indexingCandidates(index, { courseId: '230' }, selection).map(item => item.id);
  assert.deepEqual(ids(['246', '230']), ['three', 'one', 'two']);
  assert.deepEqual(ids(['246']), ['one', 'two']);
  assert.deepEqual(ids(null), ['three']);
});
