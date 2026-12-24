const DATABASE = 'spotlight-pdf-v1';
export async function openPdfCache() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('documents', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  function run(mode, operation, read = request => request?.result) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('documents', mode);
      const request = operation(transaction.objectStore('documents'));
      transaction.oncomplete = () => resolve(read(request));
      transaction.onabort = transaction.onerror = () => reject(transaction.error || new Error('Document cache unavailable.'));
    });
  }
  return {
    // Preserve getAll key order for equally ranked hits. Read all keys
    // in a single transaction so each search sees a consistent snapshot.
    getMany: ids => run('readonly',
      store => [...ids].sort((a, b) => indexedDB.cmp(a, b)).map(id => store.get(id)),
      requests => requests.map(request => request.result).filter(Boolean)),
    all: () => run('readonly', store => store.getAll()),
    put: document => run('readwrite', store => store.put(document)),
    replace: (document, removed) => run('readwrite', store => {
      for (const id of removed) store.delete(id);
      store.put(document);
    }),
    remove: ids => run('readwrite', store => { for (const id of ids) store.delete(id); }),
    clear: () => run('readwrite', store => store.clear()), close: () => db.close()
  };
}
