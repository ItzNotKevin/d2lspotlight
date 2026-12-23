import { filterResources } from '../learn/search.js';
import { hybridSearch } from './hybrid.js';
import { matchesOperators } from './operators.js';
import { mergePdfResults } from './pdf/core.js';
import { mergePassageMatches } from './semantic/passages.js';

// All three retrieval paths share one final set of user constraints.
export function combineSearch(resources, options, semantic = [], keywordPages = [], semanticPages = []) {
  const { query, constraints } = options;
  if (!query && options.rawQuery?.trim()) {
    return filterResources(resources, options).filter(item => matchesOperators(item, constraints)).slice(0, 100);
  }
  const metadata = hybridSearch(resources, options, semantic);
  const passages = semanticPages.filter(item => matchesOperators(item, constraints, item.passageText));
  return mergePdfResults(metadata, mergePassageMatches(keywordPages, passages), 100, query);
}
