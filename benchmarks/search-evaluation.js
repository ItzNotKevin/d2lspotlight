import { searchPlan } from '../src/search/operators.js';
import { combineSearch } from '../src/search/results.js';
import { passageScore, documentPassages, passageMatches } from '../src/search/semantic/passages.js';
import { resourceText, cosineSimilarity } from '../src/search/semantic/model.js';
import { semanticQueryText, semanticNaturalQuery } from '../src/search/rank.js';
import { semanticConstraintsMatch } from '../src/search/hybrid.js';
import { filterResources } from '../src/learn/search.js';
import { pdfRevision, notesSection } from '../src/search/pdf/core.js';
import { searchPdfCache } from '../src/search/pdf/background.js';

export function validateSearchEvaluation(data) {
  if (!Array.isArray(data.resources) || !Array.isArray(data.documents) || !Array.isArray(data.queries) || !data.queries.length) throw new Error('Expected resources, documents, and nonempty queries arrays.');
  const ids = new Set();
  for (const resource of data.resources) {
    if (typeof resource.id !== 'string' || !resource.id || ids.has(resource.id)) throw new Error('Resources need unique IDs.');
    ids.add(resource.id);
  }
  for (const document of data.documents) {
    if (!ids.has(document.resourceId) || !Array.isArray(document.pages)) throw new Error('Document must reference an existing resource and contain pages.');
    for (const page of document.pages) if (!Number.isInteger(page.page) || page.page < 1 || typeof page.text !== 'string') throw new Error('Pages need a positive physical page/location index and text.');
  }
  for (const query of data.queries) {
    if (query.page != null && (query.relevant?.length !== 1 || !data.documents.some(document =>
      document.resourceId === query.relevant[0] && document.pages.some(page => page.page === query.page)))) {
      throw new Error('A page label requires one relevant document with that page.');
    }
  }
  for (const query of data.queries) if (typeof query.text !== 'string' || !query.text.trim() || !Array.isArray(query.relevant) || query.relevant.some(id => !ids.has(id))) throw new Error('Queries need text and relevant resource IDs (or an empty list for no answer).');
}

export async function evaluateSearch(data, { embed, rerank }) {
  validateSearchEvaluation(data);
  const resources = data.resources.map(resource => ({ ...resource, accountId: 'evaluation', notesSection: notesSection(resource) }));
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  const documents = data.documents.map(document => ({ ...document, id: document.resourceId, accountId: 'evaluation', revision: pdfRevision(byId.get(document.resourceId)) }));
  const { passages } = documentPassages(resources, documents);
  const vectors = [];
  for (const resource of [...resources, ...passages]) {
    const context = await embed(resourceText(resource));
    vectors.push({ resource, context, title: resource.semanticPassage ? context : await embed(resourceText(resource, 'title')) });
  }
  const rows = [];
  for (const query of data.queries) {
    const started = performance.now();
    const { query: text, constraints } = searchPlan(query.text);
    const options = { ...query.filters, history: data.history || {}, rawQuery: query.text, query: text, constraints };
    const vector = await embed(semanticQueryText(text));
    const natural = await embed(semanticNaturalQuery(text) || semanticQueryText(text));
    const filtered = new Set(filterResources(resources, { ...options, parentOnly: true }).map(resource => resource.id));
    const allowed = new Set(resources.filter(resource => filtered.has(resource.id) && semanticConstraintsMatch(resource, text)).map(resource => resource.id));
    const matches = vectors.filter(({ resource }) => allowed.has(resource.resourceId || resource.id)).map(({ resource, context, title }) => ({ id: resource.id,
      score: passageScore(resource, text, Math.max(cosineSimilarity(vector, context), cosineSimilarity(vector, title), cosineSimilarity(natural, context), cosineSimilarity(natural, title))) }));
    const keyword = await searchPdfCache({ all: async () => documents }, { accountId: 'evaluation', resources: resources.filter(resource => resource.source === 'LEARN'), history: data.history || {} }, text, options);
    const semantic = passageMatches(matches, passages);
    const initial = combineSearch(resources, options, matches, keyword, semantic);
    const results = rerank ? await rerank(text, initial) : initial;
    const top5 = [...new Set(results.map(resource => resource.resourceId || resource.id))].slice(0, 5);
    const hits = top5.filter(id => query.relevant.includes(id));
    const firstRelevantRank = top5.findIndex(id => query.relevant.includes(id)) + 1;
    const missing = query.relevant.filter(id => !top5.includes(id)).map(id => ({
      id, reason: !filtered.has(id) ? 'excluded-by-filters' : !allowed.has(id) ? 'excluded-by-query-constraints' : 'not-in-top-five',
      hasDocumentText: documents.some(document => document.resourceId === id && document.pages.some(page => page.text.trim())),
    }));
    const pageResult = query.page == null ? {} : {
      expectedPage: query.page, actualPage: results[0]?.pdfPage ?? null,
      pageHit: firstRelevantRank === 1 && results[0]?.pdfPage === query.page,
    };
    rows.push({ ...pageResult, latencyMs: performance.now() - started, query: query.text, filters: query.filters || {}, expected: query.relevant, top5, missing,
      hitAt1: firstRelevantRank === 1, reciprocalRankAt5: firstRelevantRank ? 1 / firstRelevantRank : 0,
      hit: hits.length > 0, recall: query.relevant.length ? hits.length / query.relevant.length : null,
      unexpectedAnswer: query.relevant.length === 0 && top5.length > 0 });
  }
  const positives = rows.filter(row => row.expected.length), negatives = rows.filter(row => !row.expected.length);
  const pages = rows.filter(row => row.expectedPage != null);
  const times = rows.map(row => row.latencyMs).sort((a, b) => a - b);
  return { pageQueries: pages.length, pageHitAt1: pages.length ? pages.filter(row => row.pageHit).length / pages.length : null,
    p50Ms: times[Math.ceil(times.length * .5) - 1], p95Ms: times[Math.ceil(times.length * .95) - 1],
    queries: rows.length, positiveQueries: positives.length, noAnswerQueries: negatives.length,
    hitAt1: positives.length ? positives.filter(row => row.hitAt1).length / positives.length : null,
    meanReciprocalRankAt5: positives.length ? positives.reduce((sum, row) => sum + row.reciprocalRankAt5, 0) / positives.length : null,
    hitAt5: positives.length ? positives.filter(row => row.hit).length / positives.length : null,
    recallAt5: positives.length ? positives.reduce((sum, row) => sum + row.recall, 0) / positives.length : null,
    noAnswerFalsePositiveRate: negatives.length ? negatives.filter(row => row.unexpectedAnswer).length / negatives.length : null, rows };
}
