import { matchesQueryConstraints } from '../rank.js';
import { CACHE_KEY, emptyIndex } from '../../learn/cache.js';
import { filterResources } from '../../learn/search.js';
import { ensureDocument } from '../semantic/background.js';
import { openPdfCache } from './cache.js';
import { MAX_CACHE_CHARS, MAX_DOCUMENTS, pdfRevision, notesSection, preparePageSearch, searchPreparedPages, pdfPageUrl } from './core.js';
import { studyWeight } from '../relevance.js';
import { isSearchSender } from '../../message-sender.js';
import { PDF_PROGRESS_KEY, reconcilePdfProgress, updatePdfProgress } from './progress.js';
import { planPdfRetention } from './retention.js';
import { documentFormat, documentDownloadUrl, isSearchableDocument } from '../documents.js';
import { OCR_VERSION } from '../ocr/config.js';
import { applyOcrPage, nextOcrPage, nextOcrRegion } from '../ocr/cache.js';
let ocrAvailability;
async function ocrAvailable() {
  ocrAvailability ||= fetch(chrome.runtime.getURL('dist/ocr-manifest.json')).then(response => response.json()).then(value => value.available && value.version === OCR_VERSION).catch(() => false);
  return ocrAvailability;
}

let queue = Promise.resolve();
const active = new Map();
async function indexSnapshot() { return (await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY] || emptyIndex(); }
function withCache(operation) {
  const task = queue.then(async () => {
    const cache = await openPdfCache();
    try { return await operation(cache); } finally { cache.close(); }
  });
  queue = task.catch(() => {});
  return task;
}
function currentDocument(document, index) {
  return document.accountId === index.accountId && index.resources.some(resource => resource.id === document.id && pdfRevision(resource) === document.revision);
}
function cancel(id) {
  active.delete(id);
  chrome.runtime.sendMessage({ target: 'pdf-offscreen', action: 'cancel', id }).catch(() => {});
}
export async function clearPdfCache() {
  for (const id of active.keys()) cancel(id);
  await withCache(async cache => { await cache.clear(); await chrome.storage.local.remove(PDF_PROGRESS_KEY); });
  await chrome.storage.local.set({ pdfCacheRevision: crypto.randomUUID() });
}

export async function pdfStatus(cache, index) {
  const all = await cache.all();
  const stale = all.filter(document => !currentDocument(document, index));
  if (stale.length) await cache.remove(stale.map(document => document.id));
  const documents = all.filter(document => currentDocument(document, index));
  return { ok: true, documents: documents.map(({ id, revision, pages, chars, totalPages, partial, emptyPages, ocr }) =>
    ({ id, revision, pages: pages.length, chars, totalPages, partial, emptyPages, ocr })),
    chars: documents.reduce((sum, document) => sum + document.chars, 0), limit: MAX_CACHE_CHARS };
}

export async function searchPdfCache(cache, index, query, filters = {}) {
  const plan = preparePageSearch(query);
  if (!plan) return [];
  const resources = index.resources.filter(isSearchableDocument).map(resource => {
    const section = notesSection(resource);
    return { ...resource, source: 'LEARN', notesSection: section, instructor: index.pdfLabels?.[section] || '' };
  });
  const allowed = new Map(filterResources(resources, { ...filters, parentOnly: true, history: index.history })
    .filter(resource => matchesQueryConstraints(resource, plan.parsed)).map(resource => [resource.id, resource]));
  if (!allowed.size) return [];
  // Avoid cloning the entire cache for narrow searches. For broad searches
  // one bulk read is cheaper than queuing a request per possible document.
  const documents = cache.getMany && allowed.size <= 16 ? await cache.getMany([...allowed.keys()]) : await cache.all();
  const matches = [];
  for (const document of documents) {
    const resource = allowed.get(document.id);
    if (!resource || document.accountId !== index.accountId || document.revision !== pdfRevision(resource)) continue;
    for (const evidence of searchPreparedPages(resource, document.pages, plan, 3, filters.constraints)) {
      matches.push({ ...resource, id: `${resource.id}:page:${evidence.page}`, resourceId: resource.id,
        url: documentFormat(resource) === 'PDF' ? pdfPageUrl(resource, evidence.page) : resource.url, parentUrl: resource.url, pdfMatch: true,
        documentLocation: evidence.location, correctedTerm: evidence.correctedTerm,
        ocrMatch: evidence.ocrMatch,
        pdfPage: evidence.page, snippet: evidence.snippet, pdfScore: evidence.score, pdfPhraseMatch: evidence.phraseMatch, pdfPartial: document.partial });
    }
  }
  return matches.sort((a, b) => b.pdfScore * studyWeight(b, query) - a.pdfScore * studyWeight(a, query) || a.pdfPage - b.pdfPage).slice(0, 50);
}

export function registerPdfSearch() {
  const queuedSearches = new Map();
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'ocr-stage' && sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL('semantic.html')) {
      if (active.has(message.id)) chrome.storage.session.set({ spotlightOcrStage: { stage: String(message.stage).slice(0, 80) } }).catch(() => {});
      reply({ ok: true }); return;
    }
    if (message?.type !== 'pdf-index' || !isSearchSender(sender, chrome.runtime.id)) return;
    const id = `${sender.tab?.id ?? 'standalone'}:${String(message.requestId || '').slice(0, 100)}`;
    let onLearn = false;
    try { onLearn = new URL(sender.url).origin === 'https://learn.uwaterloo.ca'; } catch {}
    if (message.action === 'cancel') { cancel(id); reply({ ok: true }); return; }
    (async () => {
      if (message.action === 'status') return withCache(async cache => {
        const index = await indexSnapshot();
        const status = await pdfStatus(cache, index);
        const saved = (await chrome.storage.local.get(PDF_PROGRESS_KEY))[PDF_PROGRESS_KEY];
        const progress = reconcilePdfProgress(saved, index, status.documents);
        if (JSON.stringify(saved) !== JSON.stringify(progress)) await chrome.storage.local.set({ [PDF_PROGRESS_KEY]: progress });
        return { ...status, progress: progress.entries, ocrAvailable: await ocrAvailable() };
      });
      if (message.action === 'progress' && onLearn) return withCache(async cache => {
        const index = await indexSnapshot();
        const saved = (await chrome.storage.local.get(PDF_PROGRESS_KEY))[PDF_PROGRESS_KEY];
        const next = updatePdfProgress(saved, index, message);
        const status = await pdfStatus(cache, index);
        const progress = reconcilePdfProgress(next, index, status.documents);
        await chrome.storage.local.set({ [PDF_PROGRESS_KEY]: progress, pdfProgressRevision: crypto.randomUUID() });
        return { ...status, progress: progress.entries };
      });
      if (message.action === 'search') {
        // A slow cache operation can leave several keystrokes queued. Only
        // the latest query from each Spotlight instance still needs a scan.
        const client = sender.documentId || sender.tab?.id || 'standalone';
        queuedSearches.set(client, message);
        try {
          return await withCache(async cache => {
            if (queuedSearches.get(client) !== message) return { ok: true, matches: [] };
            const before = await indexSnapshot();
            const matches = await searchPdfCache(cache, before, String(message.query || '').slice(0, 300), message.filters || {});
            const after = await indexSnapshot();
            return before.generation === after.generation && before.accountId === after.accountId ? { ok: true, matches } : { ok: true, matches: [] };
          });
        } finally {
          if (queuedSearches.get(client) === message) queuedSearches.delete(client);
        }
      }
      if (message.action === 'touch') return withCache(async cache => {
        const index = await indexSnapshot();
        if (index.accountId !== message.accountId) return { ok: true };
        const document = (await cache.all()).find(document => document.id === message.resourceId && currentDocument(document, index));
        if (document) await cache.put({ ...document, lastUsedAt: Date.now() });
        return { ok: true };
      });
      if (message.action === 'prioritize-course' && onLearn) return withCache(async cache => {
        const index = await indexSnapshot();
        if (index.accountId !== message.accountId || index.generation !== message.generation || !index.courses.some(course => course.id === message.courseId)) throw new Error('LEARN data changed. Reopen Spotlight.');
        for (const id of active.keys()) cancel(id);
        await chrome.storage.local.set({ [`pdfIndexCourses:${index.accountId}`]: [message.courseId] });
        await chrome.storage.local.set({ pdfCacheRevision: crypto.randomUUID() });
        return pdfStatus(cache, index);
      });
      if (!['extract', 'ocr', 'ocr-error', 'preview'].includes(message.action) || !onLearn) throw new Error('Index documents from a signed-in LEARN tab.');
      const before = await indexSnapshot();
      const resource = before.resources.find(resource => resource.id === message.resourceId && isSearchableDocument(resource) && documentDownloadUrl(resource));
      if (!resource || before.accountId !== message.accountId || before.generation !== message.generation || (message.revision && message.revision !== pdfRevision(resource))) throw new Error('LEARN data changed. Reopen Spotlight.');
      const preview = message.action === 'preview';
      if (preview && (!Number.isInteger(message.page) || message.page < 1 || message.revision !== pdfRevision(resource))) throw new Error('Preview unavailable.');
      if (preview && resource.type !== 'PDF') {
        return withCache(async cache => {
          const [doc] = await cache.getMany([resource.id]);
          const after = await indexSnapshot();
          if (!doc || !currentDocument(doc, after) || after.generation !== before.generation || after.accountId !== before.accountId) throw new Error('Preview expired.');
          return { ok: true, text: doc.pages.find(page => page.page === message.page)?.text };
        });
      }
      const isOcr = !preview && message.action !== 'extract';
      if (isOcr && (resource.type !== 'PDF' || message.revision !== pdfRevision(resource))) throw new Error('Choose a current PDF for handwriting scanning.');
      if (message.action === 'ocr-error') return withCache(async cache => {
        const index = await indexSnapshot();
        if (index.accountId !== before.accountId || index.generation !== before.generation) throw new Error('LEARN data changed.');
        const document = (await cache.all()).find(doc => doc.id === resource.id && currentDocument(doc, index));
        if (document) await cache.put({ ...document, ocr: { ...document.ocr, error: String(message.error || 'Handwriting scan failed.').slice(0, 200) } });
        await chrome.storage.local.set({ pdfCacheRevision: crypto.randomUUID() });
        return { ok: true };
      });
      let cached;
      if (isOcr) {
        if (!await ocrAvailable()) throw new Error('Local handwriting models are not installed.');
        cached = await withCache(async cache => (await cache.all()).find(doc => doc.id === resource.id && currentDocument(doc, before)));
        if (!cached || nextOcrPage(cached) > cached.pages.length) throw new Error('No remaining handwriting pages.');
      }
      if (active.size >= 2 || active.has(id)) throw new Error('Document indexing is busy in another tab. Retry shortly.');
      active.set(id, true);
      try {
        await ensureDocument();
        if (!active.has(id)) throw new Error('Document indexing cancelled.');
        const response = await chrome.runtime.sendMessage({ target: 'pdf-offscreen', action: message.action, page: cached ? nextOcrPage(cached) : preview ? message.page : undefined, regionOffset: cached ? nextOcrRegion(cached) : 0, id, bytes: message.bytes, format: documentFormat(resource) });
        if (!response?.ok) throw new Error(response?.error || 'Document extraction unavailable.');
        if (preview) {
          const after = await indexSnapshot();
          if (!active.has(id) || after.accountId !== before.accountId || after.generation !== before.generation ||
            !after.resources.some(item => item.id === resource.id && pdfRevision(item) === message.revision)) throw new Error('Preview expired.');
          return { ok: true, image: response.document };
        }
        return await withCache(async cache => {
          const after = await indexSnapshot();
          if (!active.has(id) || after.accountId !== before.accountId || after.generation !== before.generation
            || !after.resources.some(item => item.id === resource.id && pdfRevision(item) === pdfRevision(resource))) throw new Error('LEARN data changed. Reopen Spotlight.');
          const snapshot = (await cache.all()).filter(document => currentDocument(document, after));
          const current = snapshot.find(document => document.id === resource.id);
          if (isOcr && (!current || nextOcrPage(current) !== nextOcrPage(cached) || nextOcrRegion(current) !== nextOcrRegion(cached))) throw new Error('Handwriting progress changed. Reopen Spotlight.');
          const all = snapshot.filter(document => document.id !== resource.id);
          await cache.remove((await cache.all()).filter(document => !currentDocument(document, after)).map(document => document.id));
          const pinsKey = `pdfPinnedCourses:${after.accountId}`;
          const savedPins = (await chrome.storage.local.get(pinsKey))[pinsKey];
          const pins = Array.isArray(savedPins) ? savedPins : [];
          const incoming = isOcr ? applyOcrPage(current, response.document) : { ...response.document, id: resource.id, accountId: before.accountId, revision: pdfRevision(resource), indexedAt: Date.now(), lastUsedAt: Date.now() };
          const removed = planPdfRetention(all, incoming, after.resources, pins);
          if (removed.length) {
            const saved = (await chrome.storage.local.get(PDF_PROGRESS_KEY))[PDF_PROGRESS_KEY];
            const progress = reconcilePdfProgress(saved, after);
            for (const document of all.filter(document => removed.includes(document.id))) progress.entries[document.id] = { revision: document.revision, state: 'evicted', updatedAt: Date.now() };
            await chrome.storage.local.set({ [PDF_PROGRESS_KEY]: progress });
          }
          // The cache transaction either removes old text and saves the new PDF,
          // or preserves everything. A failed transaction's markers reconcile
          // away on the next status read because the old text is still present.
          await cache.replace(incoming, removed);
          await chrome.storage.local.set({ pdfCacheRevision: crypto.randomUUID() });
          return { ok: true, document: { ...incoming, pages: incoming.pages.length } };
        });
      } finally { active.delete(id); }
    })().then(reply, error => reply({ ok: false, error: error.message || 'Document search unavailable.' }));
    return true;
  });
}
