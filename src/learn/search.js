import { matchesOperators } from '../search/operators.js';
import { compareDateIntent, prepareSearchQuery, rankResource } from '../search/rank.js';
import { studyWeight } from '../search/relevance.js';

export function filterResources(resources, { courseId = '', source = '', documents = false, recent = false, history = {}, notesSection = '', instructor = '', documentId = '', constraints, parentOnly = false } = {}) {
  return resources.filter((resource) => {
    return matchesOperators(resource, constraints, '', parentOnly) && (!documentId || (resource.resourceId || resource.id) === documentId) &&
      (!courseId || resource.courseId === courseId) &&
      (!source || resource.source === source) &&
      (!notesSection || resource.notesSection === notesSection) &&
      (!instructor || resource.instructor === instructor) &&
      (!documents || ['PDF', 'DOC', 'NOTES', 'SLIDES'].includes(resource.type)) &&
      (!recent || Boolean(history[resource.id]));
  });
}

export function searchResources(resources, { query = '', limit = 100, history = {}, ...filters } = {}) {
  if (!query.trim()) {
    const results = filterResources(resources, { ...filters, history });
    const opened = results.filter((resource) => history[resource.id]);
    return (opened.length ? opened.sort((a, b) => history[b.id] - history[a.id]) : results).slice(0, 8);
  }
  return rankResources(resources, { query, ...filters, history }).slice(0, limit).map(({ resource }) => resource);
}

// Only reinforce repeated choices for this exact query. Removing the recent
// search removes its preference as well.
export function preferenceBoost({ searches, query, rawQuery }, parsed) {
  if (!searches?.length || parsed.dateOrder || parsed.assignments.length) return () => 1;
  const key = (rawQuery || query).trim().replace(/\s+/g, ' ').toLowerCase();
  const choice = searches.find(item => item.query.toLowerCase() === key);
  return resource => choice?.count >= 2 && choice.resourceId === (resource.resourceId || resource.id)
    ? 1 + .01 * Math.min(choice.count, 5) : 1;
}

export function rankResources(resources, { query = '', ...filters } = {}) {
  const parsed = prepareSearchQuery(resources, query);
  const boost = preferenceBoost({ ...filters, query }, parsed);
  return filterResources(resources, filters).map((resource, order) => ({ resource, order, rank: rankResource(resource, parsed) }))
    .filter((item) => item.rank)
    .sort((a, b) => compareDateIntent({ ...a, courseRelevance: a.rank.courseRelevance }, { ...b, courseRelevance: b.rank.courseRelevance }, parsed)
      || Number(b.rank.exactTitle) - Number(a.rank.exactTitle) || Number(b.rank.exactIdentifier) - Number(a.rank.exactIdentifier) || b.rank.score * studyWeight(b.resource, query) * boost(b.resource) - a.rank.score * studyWeight(a.resource, query) * boost(a.resource) || a.order - b.order);
}
