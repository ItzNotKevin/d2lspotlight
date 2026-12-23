import { semanticNaturalQuery } from '../rank.js';
import { extractCourseCode } from '../courseCode.js';
import { MIN_SIMILARITY } from './config.js';
import { pdfRevision, pdfPageUrl, notesSection } from '../pdf/core.js';
import { isSearchableDocument, documentFormat, documentDownloadUrl } from '../documents.js';

export const MAX_PASSAGES = 2000;
export const PASSAGE_CHARS = 600;
export const PASSAGE_OVERLAP = 100;
export const MIN_PASSAGE_SIMILARITY = MIN_SIMILARITY;

// Keep passages within one physical page/Office location. OCR stays in the
// existing labelled keyword path until semantic OCR accuracy is evaluated.
export function documentPassages(resources, documents, { maxPassages = MAX_PASSAGES } = {}) {
  const parents = new Map(resources.filter(resource => resource.source === 'LEARN' && isSearchableDocument(resource) && documentDownloadUrl(resource)).map(resource => [resource.id, resource]));
  const groups = [];
  const totals = {};
  for (const document of documents) {
    const parent = parents.get(document.id);
    if (!parent || !parent.accountId || document.accountId !== parent.accountId || document.revision !== pdfRevision(parent)) continue;
    const chunks = [];
    for (const page of document.pages || []) {
      if (!Number.isInteger(page.page) || page.page < 1) continue;
      const text = String(page.text || '');
      for (let start = 0; start < text.length; start += PASSAGE_CHARS - PASSAGE_OVERLAP) {
        const passageText = text.slice(start, start + PASSAGE_CHARS).trim();
        if (!passageText) continue;
        chunks.push({ ...parent, id: `${parent.id}:passage:${page.page}:${start}`, resourceId: parent.id,
          semanticPassage: true, passageText, pdfPage: page.page, documentLocation: page.location,
          pdfPartial: document.partial, notesSection: notesSection(parent) });
        if (start + PASSAGE_CHARS >= text.length) break;
      }
    }
    totals[parent.id] = chunks.length;
    if (chunks.length) groups.push(chunks);
  }
  // Allocate the budget fairly across documents, then sample across each whole
  // document rather than silently indexing only the beginning of a large book.
  const quotas = groups.map(() => 0);
  let remaining = Math.max(0, Math.min(MAX_PASSAGES, Math.floor(maxPassages)));
  while (remaining > 0) {
    let allocated = false;
    for (let i = 0; i < groups.length && remaining > 0; i++) {
      if (quotas[i] < groups[i].length) { quotas[i]++; remaining--; allocated = true; }
    }
    if (!allocated) break;
  }
  const passages = groups.flatMap((chunks, group) => Array.from({ length: quotas[group] }, (_, i) => chunks[Math.floor(i * chunks.length / quotas[group])]));
  return { passages, totals };
}

// A topic alone is weak evidence for a more specific keyword phrase.
// Keep natural questions and purely semantic matches on the paraphrase path.
function missingQualifiers(query, text) {
  const topic = semanticNaturalQuery(query).toLowerCase();
  if (/^(?:how|what|when|where|why|which|who|does|can|is|are)\b/.test(topic)) return false;
  const terms = [...new Set(topic.match(/\b[a-z]{4,}\b/g))];
  if (terms.length < 4) return false;
  const words = new Set(text.toLowerCase().match(/\b[a-z]{4,}\b/g));
  const supported = term => words.has(term) || words.has(term + 's') || (term.endsWith('s') && words.has(term.slice(0, -1)));
  return supported(terms[0]) && terms.slice(-2).every(term => !supported(term))
    && terms.filter(supported).length <= terms.length / 2;
}

export function passageScore(resource, query, similarity) {
  const margin = 0.05;
  if (!resource.semanticPassage || similarity < MIN_PASSAGE_SIMILARITY - margin) return similarity;
  if (missingQualifiers(query, resource.passageText)) return similarity * 0.5;
  if (similarity >= MIN_PASSAGE_SIMILARITY) return similarity;

  // Give borderline passages a small boost when the course and a long word match.
  const course = extractCourseCode(query);
  if (!course || course !== extractCourseCode(resource.course)) return similarity;
  const words = query.toLowerCase().match(/\b[a-z]+\b/g) || [];
  if (words.length < 5) return similarity;
  const terms = new Set(resource.passageText.toLowerCase().match(/\b[a-z]{6,}\b/g));
  return words.some(word => terms.has(word)) ? MIN_PASSAGE_SIMILARITY : similarity;
}

export function passageMatches(matches, resources) {
  const byId = new Map(resources.filter(resource => resource.semanticPassage).map(resource => [resource.id, resource]));
  return matches.filter(match => Number.isFinite(match.score) && match.score >= MIN_PASSAGE_SIMILARITY && match.score <= 1 && byId.has(match.id))
    .sort((a, b) => b.score - a.score).map(match => {
      const passage = byId.get(match.id);
      return { ...passage, id: `${passage.resourceId}:page:${passage.pdfPage}`, pdfMatch: true, semanticMatch: true,
        semanticPassage: true, pdfScore: match.score * 40,
        url: documentFormat(passage) === 'PDF' ? pdfPageUrl(passage, passage.pdfPage) : passage.url,
        parentUrl: passage.url, snippet: passage.passageText };
    });
}

export function mergePassageMatches(keyword, semantic, limit = 50) {
  const seen = new Set();
  return [...keyword, ...semantic].filter(match => {
    const key = JSON.stringify([match.resourceId, match.pdfPage]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}
