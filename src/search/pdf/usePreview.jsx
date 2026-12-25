import { useEffect, useState } from 'react';
import { isSearchableDocument } from '../documents.js';
import { downloadDocument, encodePdf, pdfRevision } from './core.js';
import { pdfMessage } from './usePdfIndex.jsx';

export function usePreview(resource, session) {
  const [preview, setPreview] = useState(null);
  const resourceId = resource.resourceId || resource.id;
  const page = resource.pdfPage || 1;
  const revision = pdfRevision(resource);
  const { accountId, generation } = session || {};
  const enabled = generation && accountId && resource.source === 'LEARN' && isSearchableDocument(resource);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    let sent = false;
    const timer = setTimeout(async () => {
      try {
        const bytes = resource.type === 'PDF' ? encodePdf(await downloadDocument(resource, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        })) : undefined;
        controller.signal.throwIfAborted();
        sent = true;
        const response = await pdfMessage('preview', { requestId, accountId, generation, resourceId, revision, page, bytes });
        if (!controller.signal.aborted) setPreview(response);
      } catch (error) {
        if (!controller.signal.aborted) setPreview({ failed: error.message });
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (sent) pdfMessage('cancel', { requestId }).catch(() => {});
    };
  }, [enabled, generation, accountId, resourceId, page, revision]);
  return enabled ? preview || { pending: true } : {};
}
