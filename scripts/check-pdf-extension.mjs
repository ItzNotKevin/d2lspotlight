import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { wordFixture, largeSlideFixture } from '../tests/fixtures/office.js';
import { searchPdfFixture } from '../tests/fixtures/search-pdf.js';

// A disposable fixture extension grants access only to an intercepted LEARN origin.
// No request reaches LEARN and no existing browser profile is used.
const temporary = await mkdtemp(join(tmpdir(), 'spotlight-pdf-check-'));
const ocrPdfBytes = process.env.SPOTLIGHT_OCR_PDF ? await readFile(process.env.SPOTLIGHT_OCR_PDF) : null;
const extension = join(temporary, 'extension');
for (const path of ['src', 'dist', 'background.js', 'semantic.html', 'spotlight.html']) await cp(resolve(path), join(extension, path), { recursive: true,
  filter: source => Boolean(ocrPdfBytes) || !source.includes('/ocr-models') });
if (!ocrPdfBytes) await writeFile(join(extension, 'dist/ocr-manifest.json'), JSON.stringify({ available: false }));
// Expose the statically imported handler only in the disposable fixture: dynamic
// import is disallowed in service workers, and production has no debug globals.
await writeFile(join(extension, 'dist/background.js'), `${await readFile('dist/background.js', 'utf8')}\nimport { toggleSpotlight as fixtureToggle } from '../src/toggle.js';\nglobalThis.__spotlightToggleForTest = fixtureToggle;\n`);
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
await writeFile(join(extension, 'manifest.json'), JSON.stringify({ ...manifest, host_permissions: ['https://learn.uwaterloo.ca/*', 'https://student.cs.uwaterloo.ca/*', 'https://example.test/*'] }));
const browser = spawn(process.env.SPOTLIGHT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${join(temporary, 'profile')}`, '--remote-debugging-pipe'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const browserClosed = new Promise(resolveClose => browser.once('close', resolveClose));
let sequence = 0, buffered = '';
let callTimeout = 20000;
const pending = new Map();
const errors = [];
const requested = [];
let loggedOut = false;
let officeEnabled = false;
let sessionDelay = 0;
let failSecondPdf = false;
let delaySecondPdf = 0;
const assignmentDeadline = new Date();
assignmentDeadline.setHours(23, 59, 59, 999);
function call(method, params = {}, sessionId) {
  return new Promise((resolveCall, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser check timed out: ${method}`)); }, callTimeout);
    pending.set(id, { resolve: resolveCall, reject, timer });
    browser.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
}
browser.on('error', error => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); } pending.clear(); });
const origin = 'https://learn.uwaterloo.ca';
const pdfBytes = searchPdfFixture();
function fixture(url) {
  const destination = new URL(url);
  const path = destination.pathname;
  if (destination.hostname === 'student.cs.uwaterloo.ca') {
    const navigation = '<nav><a href="index.shtml">Home</a><a href="assignments.shtml">Assignment information</a><a href="schedule.shtml">Schedule</a><a href="outline.shtml">Course outline</a><a href="officehours.shtml">Office hours</a></nav>';
    const body = path.endsWith('assignments.shtml') ? '<h1>Assignment Information</h1><h2 id="lates">Lates</h2><p>Late submissions receive no credit.</p>'
      : path.endsWith('schedule.shtml') ? '<h1>Schedule</h1><p>Assessment deadlines are in the <a href="outline.shtml">course outline</a>.</p>'
      : path.endsWith('outline.shtml') ? '<h1>Course Outline</h1><p>Read the <a href="https://outline.uwaterloo.ca/viewer/view/fixture">official outline</a>.</p>'
      : path.endsWith('officehours.shtml') ? '<h1>Office Hours</h1><p>Visit the teaching team on Wednesdays.</p>'
      : '<h1>Welcome to CS 246</h1><p>This website holds course information.</p>';
    return ['text/html', `<html><head><title>CS 246 Fall 2026</title></head><body>${navigation}<main>${body}</main></body></html>`];
  }
  if (path === '/d2l/home/246') return ['text/html', '<!doctype html><title>CS 246 LEARN fixture</title><section><h1>CS 246 does NOT use LEARN</h1><p>Course webpage: <a href="https://student.cs.uwaterloo.ca/~cs246/F26/index.shtml">CS 246 course website</a></p><a href="https://student.cs.uwaterloo.ca/~cs246/W26/index.shtml">Old term</a></section>'];
  if (path === '/office-fixture') return ['text/html', '<!doctype html><title>Office fixture</title><h1>Office content search</h1>'];
  if (path === '/content/enforced/246/notes.docx') return ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from(wordFixture())];
  if (path === '/d2l/api/le/1.82/246/content/topics/2461/file') return ['application/vnd.openxmlformats-officedocument.presentationml.presentation', Buffer.from(largeSlideFixture())];
  if (path === '/') return ['text/html', '<!doctype html><title>Fixture LEARN</title><h1>PDF search fixture</h1>'];
  if (path === '/d2l/api/versions/') return ['application/json', JSON.stringify([
    { ProductCode: 'lp', SupportedVersions: ['1.49'] }, { ProductCode: 'le', SupportedVersions: ['1.82'] }])];
  if (path.endsWith('/users/whoami')) return ['application/json', JSON.stringify({ Identifier: 'fixture-account' })];
  if (path.includes('/enrollments/myenrollments/')) return ['application/json', JSON.stringify({ Items: [230, 231, 246].map(id =>
    ({ OrgUnit: { Id: id, Code: `${id === 246 ? 'CS' : 'STAT'}_${id}_001_F26`, Name: `${id === 246 ? 'CS' : 'STAT'} ${id} Fall 2026` }, Access: { CanAccess: true } })), PagingInfo: { HasMoreItems: false } })];
  if (path.endsWith('/content/myItems/')) return ['application/json', JSON.stringify({
    Next: null, Objects: path.includes('/246/') ? [{ OrgUnitId: '246', ItemId: 2460,
      ActivityType: 3, ItemName: 'Assignment 2', DueDate: assignmentDeadline.toISOString() }] : []
  })];
  if (path.endsWith('/content/toc')) {
    if (path.includes('/246/')) return ['application/json', JSON.stringify({ Modules: officeEnabled ? [{ Title: 'Lecture notes', Topics: [
      { TopicId: 2461, Title: 'Week 2 slides', Url: '/d2l/file/lecture.pptx', TopicType: 1 },
      { TopicId: 2462, Title: 'Week 2 handout', Url: '/content/enforced/246/notes.docx', TopicType: 1 }
    ] }] : [] })];
    const course = path.includes('/230/') ? 230 : 231;
    return ['application/json', JSON.stringify({ Modules: [{ Title: 'Lecture notes', Topics: [], Modules: [{ Title: 'Instructor A', Topics: [
      { TopicId: course, Title: 'week_02.pdf', Url: `/content/enforced/${course}/notes.pdf`, TopicType: 1, LastModifiedDate: '2026-10-12' }
    ] }] }] })];
  }
  if (path.endsWith('/notes.pdf')) return ['application/pdf', Buffer.from(pdfBytes)];
  return ['application/json', JSON.stringify({ fixtureError: 'Unexpected request' })];
}
browser.stdio[4].on('data', data => {
  buffered += data.toString();
  let end;
  while ((end = buffered.indexOf('\0')) >= 0) {
    const message = JSON.parse(buffered.slice(0, end)); buffered = buffered.slice(end + 1);
    const entry = pending.get(message.id);
    if (entry) { pending.delete(message.id); clearTimeout(entry.timer); message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params;
      requested.push(request.url);
      const [type, body] = fixture(request.url);
      const responseCode = loggedOut && request.url.endsWith('/users/whoami') ? 401 : failSecondPdf && request.url.includes('/231/notes.pdf') ? 503 : 200;
      const delay = request.url.endsWith('/d2l/api/versions/') ? sessionDelay : request.url.includes('/231/notes.pdf') ? delaySecondPdf : 0;
      const fulfill = () => call('Fetch.fulfillRequest', { requestId, responseCode,
        responseHeaders: [{ name: 'Content-Type', value: type }], body: Buffer.from(body).toString('base64') }, message.sessionId).catch(error => {
          // A tab losing focus cancels its verification request before CDP replies.
          if (!error.message.includes('Invalid InterceptionId')) errors.push(error.message);
        });
      if (delay) setTimeout(fulfill, delay); else fulfill();
    }
  }
});
async function evaluate(session, expression) {
  const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session)
    .catch(error => { throw new Error(`${error.message}: ${expression.slice(0, 140)}`); });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function until(operation, assertion, description) {
  const deadline = Date.now() + 30000;
  let value;
  while (Date.now() < deadline) {
    value = await operation();
    if (assertion(value)) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error(`${description}: ${JSON.stringify(typeof value === 'string' ? value.slice(-1800) : value)}; errors: ${JSON.stringify(errors)}`);
}
try {
  const { id } = await call('Extensions.loadUnpacked', { path: extension });
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId: page } = await call('Target.attachToTarget', { targetId, flatten: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false }, page);
  await call('Runtime.enable', {}, page);
  await call('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, requestStage: 'Request' }] }, page);
  await call('Page.navigate', { url: `${origin}/` }, page);
  await until(() => evaluate(page, 'document.body?.textContent'), text => text?.includes('PDF search fixture'), 'Fixture document must load');
  const worker = await until(() => call('Target.getTargets'), result => result.targetInfos.some(target => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${id}/`)), 'Extension worker must start');
  const target = worker.targetInfos.find(target => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${id}/`));
  const { sessionId: background } = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  await call('Runtime.enable', {}, background);
  await until(() => evaluate(background, "typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)"), Boolean, 'Extension worker context must initialize');
  await evaluate(background, "chrome.storage.local.set({ handwritingIndexingEnabled: false })");
  assert.equal(await evaluate(page, "Boolean(document.getElementById('learn-spotlight-root'))"), false, 'Automatic shortcut installation must not open the overlay');
  if (process.argv.includes('--timings')) await evaluate(page, `(() => {
    const start = performance.now();
    window.firstDialogFrame = new Promise(resolve => requestAnimationFrame(function check() {
      if (document.getElementById('learn-spotlight-root')?.shadowRoot?.querySelector('[role=dialog]')) {
        resolve(Math.round(performance.now() - start));
      } else requestAnimationFrame(check);
    }));
  })()`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'K', code: 'KeyK', modifiers: 12, windowsVirtualKeyCode: 75 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'K', code: 'KeyK', modifiers: 12, windowsVirtualKeyCode: 75 }, page);
  await until(() => evaluate(page, "Boolean(document.getElementById('learn-spotlight-root')?.shadowRoot?.querySelector('[role=dialog]'))"), Boolean, 'Installed LEARN shortcut must open before any worker injection');
  if (process.argv.includes('--timings')) console.log('First shortcut to dialog frame including DevTools dispatch (ms)', await evaluate(page, 'window.firstDialogFrame'));
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.open = url => { window.__pdfTestOpened = url; }; } });
  })()`);
  const root = "document.getElementById('learn-spotlight-root')?.shadowRoot";
  assert.equal(await evaluate(page, `Boolean(${root}?.querySelector('[role=dialog]'))`), true, 'A duplicate command must not close a locally opened overlay');
  await until(() => evaluate(page, `${root}?.textContent`), text => text?.includes('2 of 2 documents'), 'Automatic PDF indexing must finish');
  assert.equal(await evaluate(page, `${root}.querySelector('[aria-label="Search settings"]').open`), false, 'Maintenance settings must start collapsed');
  await until(() => evaluate(page, `${root}?.querySelector('.ls-packs')?.textContent`), text => text?.includes('Create your first assignment pack'), 'Assignment packs must load after session verification');
  await evaluate(page, `(() => {
    const packs = ${root}.querySelector('.ls-packs');
    packs.open = true;
    const input = packs.querySelector('[aria-label="Assignment pack name"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Fixture A2');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const course = packs.querySelector('[aria-label="Assignment pack course"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(course, course.options[1].value);
    course.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await evaluate(page, `${root}.querySelector('.ls-packs form').requestSubmit()`);
  await until(() => evaluate(page, `${root}.querySelector('.ls-packs')?.textContent`), text => text?.includes('Assignment pack created.'), 'Creating a pack must persist it');
  await evaluate(page, `Array.from(${root}.querySelectorAll('.ls-packs button')).find(button => button.textContent === 'Save to assignment').click()`);
  await until(() => evaluate(page, `${root}.querySelector('.ls-pack')?.textContent`), text => text?.includes('1 saved'), 'Saving the selected result must add one reference');
  const savedPacks = await evaluate(background, `(async () => {
    const saved = await chrome.storage.local.get(null);
    return Object.entries(saved).find(([key]) => key.startsWith('assignmentPacks:v1:'))?.[1];
  })()`);
  assert.equal(savedPacks[0].name, 'Fixture A2');
  assert.equal(savedPacks[0].items.length, 1);
  assert.equal('url' in savedPacks[0].items[0], false, 'Saved packs must not retain launch URLs');
  await evaluate(page, `(() => {
    const pack = ${root}.querySelector('.ls-pack');
    pack.open = true;
    pack.querySelector('input[name=name]').value = 'Assignment 2';
    pack.querySelector('form').requestSubmit();
  })()`);
  await until(() => evaluate(page, `${root}.querySelector('.ls-pack summary')?.textContent`), text => text?.includes('Assignment 2'), 'Renaming must update the pack');
  await evaluate(page, `(() => {
    const select = ${root}.querySelector('.ls-pack select');
    select.value = 'Submit';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until(() => evaluate(background, `(async () => {
    const saved = await chrome.storage.local.get(null);
    return Object.entries(saved).find(([key]) => key.startsWith('assignmentPacks:v1:'))?.[1]?.[0]?.items[0]?.section;
  })()`), section => section === 'Submit', 'Moving a saved resource must persist its new section');
  for (const query of ['stat 230 hw2', 'stat230 a12', '']) {
    await evaluate(page, `(() => {
      const input = ${root}.querySelector('input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(() => evaluate(page, `${root}.querySelectorAll('.ls-pack').length`), count => count === (query.includes('a12') ? 0 : 1), 'Pack search must match aliases with strict assignment numbers');
  }
  await evaluate(page, `(${root}).querySelector('.ls-packs').open = false`);
  const radar = `${root}.querySelector('.ls-radar')`;
  await until(() => evaluate(page, `${radar}?.textContent`), text => text?.includes('Upcoming') && text.includes('Assignment 2'), 'Upcoming radar must show the scheduled assignment');
  const search = query => evaluate(page, `(() => {
    const input = ${root}.querySelector('input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await search('due this week');
  await until(() => evaluate(page, `${radar}?.textContent`), text => text?.includes('Due this week') && text.includes('Assignment 2'), 'Deadline command must show the fixture assignment');
  await search('cs246 a2');
  await until(() => evaluate(page, `${radar}?.textContent`), text => text?.includes('Assignments') && text.includes('Assignment 2'), 'Assignment search must show the radar card');
  await evaluate(page, `${radar}.querySelector('.ls-radar-row').click()`);
  await evaluate(page, `[...${radar}.querySelectorAll('button')].find(button => button.textContent === 'Save draft pack').click()`);
  await until(() => evaluate(page, `${radar}.textContent`), text => text?.includes('Draft saved'), 'The assignment card must save an editable pack');
  assignmentDeadline.setMinutes(assignmentDeadline.getMinutes() - 5);
  await evaluate(page, `[...${root}.querySelectorAll('button')].find(button => button.textContent === 'Refresh courses').click()`);
  await until(() => evaluate(page, `${radar}?.querySelector('time')?.dateTime`), value => value === assignmentDeadline.toISOString(), 'The assignment must reload with the new deadline');
  await evaluate(page, `(() => {
    const row = ${radar}.querySelector('.ls-radar-row');
    if (row.getAttribute('aria-expanded') === 'false') row.click();
  })()`);
  await until(() => evaluate(page, `${radar}?.textContent`), text => text?.includes('Deadline moved from'), 'The new deadline must show its previous value');
  await search('');
  console.log('Assignment radar fixture passed.');
  async function checkRealOcr(sourceUrl) {
    callTimeout = 240000;
    const payload = await evaluate(background, `(async () => {
      const key = 'learnSpotlightIndexV1', index = (await chrome.storage.local.get(key))[key];
      const resource = { id: 'real-ocr-pdf', title: 'Annotated week 5', type: 'PDF', course: 'CS246', courseId: '246', path: 'Lecture notes', pdfUrl: '${origin}/content/ocr-notes.pdf', url: '${origin}/d2l/le/content/246/viewContent/999/View' };
      await chrome.storage.local.set({ [key]: { ...index, resources: [...index.resources, resource] } });
      return { resourceId: resource.id, revision: JSON.stringify([resource.pdfUrl, resource.modifiedAt]), accountId: index.accountId, generation: index.generation };
    })()`);
    async function sourceMessage(message) {
      return evaluate(background, `(async () => {
        const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${sourceUrl}');
        return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: payload => chrome.runtime.sendMessage(payload), args: [${JSON.stringify(message)}] }))[0].result;
      })()`);
    }
    const bytes = Buffer.from(ocrPdfBytes).toString('base64');
    const native = await sourceMessage({ type: 'pdf-index', action: 'extract', requestId: 'real-ocr-native', ...payload, bytes });
    assert.equal(native.ok, true, JSON.stringify(native));
    // Resume fixture: pages 1–4 are treated as previously scanned. The real
    // offscreen worker must render and recognize physical page 5 on this run.
    await evaluate(background, `(async () => {
      const db = await new Promise(resolve => { const request = indexedDB.open('spotlight-pdf-v1', 1); request.onsuccess = () => resolve(request.result); });
      await new Promise(resolve => { const tx = db.transaction('documents', 'readwrite'), store = tx.objectStore('documents'); const request = store.get('real-ocr-pdf'); request.onsuccess = () => store.put({ ...request.result, ocr: { version: 'handwriting-v1', nextPage: 5, scannedPages: 4, totalPages: 38 } }); tx.oncomplete = resolve; }); db.close();
    })()`);
    console.log('Testing real PDF handwriting in Chrome; models run locally.');
    let lastStage = '';
    const progressTimer = setInterval(async () => {
      try { const value = await evaluate(background, "chrome.storage.session.get('spotlightOcrStage')");
        const stage = value.spotlightOcrStage?.stage; if (stage && stage !== lastStage) { console.log('OCR: ' + stage); lastStage = stage; }
      } catch {}
    }, 10000);
    let scanned;
    try {
      for (let batch = 0; batch < 6; batch++) {
        scanned = await sourceMessage({ type: 'pdf-index', action: 'ocr', requestId: 'real-ocr-scan-' + batch, ...payload, bytes });
        if (!scanned.ok || scanned.document.ocr.nextPage === 6) break;
        console.log('Saved OCR region batch: ' + scanned.document.ocr.regionOffset);
        const checkpoint = await sourceMessage({ type: 'pdf-index', action: 'search', query: 'recall', filters: { courseId: '246' } });
        if (checkpoint.matches.some(match => match.resourceId === 'real-ocr-pdf' && match.pdfPage === 5 && match.ocrMatch)) break;
      }
    }
    finally { clearInterval(progressTimer); }
    assert.equal(scanned.ok, true, JSON.stringify(scanned));
    assert.ok(scanned.document.ocr.nextPage === 6 || scanned.document.ocr.regionOffset > 0, 'OCR must save page or region resume progress');
    const results = await sourceMessage({ type: 'pdf-index', action: 'search', query: 'recall', filters: { courseId: '246' } });
    const handwriting = results.matches.find(match => match.resourceId === 'real-ocr-pdf' && match.pdfPage === 5 && match.ocrMatch);
    assert.ok(handwriting, 'Ordinary search must include handwritten Recall from physical page 5');
    assert.match(handwriting.url, /#page=5$/);
    await evaluate(background, `(async () => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${sourceUrl}');
      const open = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.getElementById('learn-spotlight-root')?.isSpotlightOpen() }))[0].result;
      if (!open) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.open = url => { window.__ocrOpened = url; }; } });
    })()`);
    const sourceTarget = (await call('Target.getTargets')).targetInfos.find(target => target.url === sourceUrl);
    const { sessionId: searchPage } = await call('Target.attachToTarget', { targetId: sourceTarget.targetId, flatten: true });
    await call('Runtime.enable', {}, searchPage);
    await evaluate(searchPage, `(() => {
      const input = ${root}.querySelector('input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'cs246 recall');
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    })()`);
    await until(() => evaluate(searchPage, `${root}.querySelector('[role=listbox]')?.textContent`), text => text?.includes('PDF page 5') && text.includes('OCR text'), 'Unified UI must display the handwriting match and its OCR label');
    await evaluate(searchPage, `${root}.querySelector('[role=option]').click()`);
    const opened = await evaluate(background, `(async () => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${sourceUrl}');
      return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__ocrOpened }))[0].result;
    })()`);
    assert.match(opened, /#page=5$/, 'Selecting the ordinary result must open physical PDF page 5');
    console.log('Real PDF OCR cache, normal search, resume progress, and page-5 URL passed.');
  }
  if (process.env.SPOTLIGHT_OCR_ONLY) {
    await checkRealOcr(origin + '/');
    assert.equal(errors.length, 0, JSON.stringify(errors));
  } else {
  async function closeAndReopen() {
    await evaluate(background, `(async () => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.getElementById('learn-spotlight-root').closeSpotlight() });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
      return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.getElementById('learn-spotlight-root')?.isSpotlightOpen() }))[0].result;
    })()`).then(open => assert.equal(open, true, 'A closing root must reopen instead of swallowing the toggle'));
  }
  await closeAndReopen();
  const { targetId: otherTab } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId: otherPage } = await call('Target.attachToTarget', { targetId: otherTab, flatten: true });
  await call('Page.bringToFront', {}, otherPage);
  await closeAndReopen();
  await call('Page.bringToFront', {}, page);
  await new Promise(resolveWait => setTimeout(resolveWait, 350));
  assert.equal(await evaluate(page, `Boolean(${root}?.querySelector('[role=dialog]'))`), true, 'Delayed background-tab exit must not remove the reopened overlay');
  await call('Target.closeTarget', { targetId: otherTab });
  async function change(selector, value) {
    await evaluate(page, `(() => {
      const element = ${root}.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('Missing input: ' + ${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set;
      setter.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true, composed: true }));
    })()`);
  }
  await change('input[type=search]', 'permutaiton');
  await until(() => evaluate(page, `Array.from(${root}.querySelectorAll('[role=option]')).some(row =>
    row.querySelector('.ls-match-reason')?.textContent === 'Similar spelling · PDF text · page 2' &&
    Array.from(row.querySelectorAll('.ls-row-snippet mark')).some(mark => mark.textContent.toLowerCase() === 'permutation'))`),
    Boolean, 'A swapped pair should highlight the actual PDF word and preserve its page');
  const rows = () => evaluate(page, `${root}?.querySelector('[role=listbox]')?.textContent`);
  await change('input[type=search]', 'permutation');
  const matched = await until(rows, text => text?.includes('PDF page 2') && text.includes('STAT_231'), 'PDF contents must match across courses');
  assert.match(matched, /ordered arrangement/);
  await evaluate(page, `${root}.querySelector('input[type=search]').focus()`);
  const press = async (key, code, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode }, page);
  };
  await press('ArrowDown', 'ArrowDown', 40);
  await press(' ', 'Space', 32);
  await until(() => evaluate(page, `${root}.querySelector('.ls-preview img')?.naturalWidth || ${root}.querySelector('.ls-preview')?.textContent`),
    width => width > 0, 'Quick Look should render the selected PDF page');
  assert.match(await evaluate(page, `${root}.querySelector('.ls-preview img').alt`), /page 2/);
  assert.deepEqual(await evaluate(background, "(async () => (await chrome.storage.local.get('learnSpotlightIndexV1')).learnSpotlightIndexV1.searches)()"), []);
  await press('Escape', 'Escape', 27);
  assert.equal(await evaluate(page, `${root}.querySelector('input[type=search]').value`), 'permutation');
  await press('ArrowUp', 'ArrowUp', 38);
  await evaluate(page, `${root}.querySelector('[aria-label="Keyboard shortcuts"]').focus()`);
  await evaluate(page, `${root}.querySelector('[aria-label="Keyboard shortcuts"]').click()`);
  assert.equal(await evaluate(page, `${root}.querySelector('.ls-keyboard-help').open`), true);
  assert.ok((await evaluate(page, `${root}.querySelector('.ls-keyboard-help-body').textContent`)).includes('Ctrl+Shift+K'));
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  assert.equal(await evaluate(page, `${root}.querySelector('.ls-keyboard-help').open`), false);
  assert.equal(await evaluate(page, `${root}.querySelector('input[type=search]').value`), 'permutation', 'Closing shortcut help must not clear the query');

  await change('input[type=search]', 'ways to arrange distinct objects');
  await until(() => evaluate(page, `Array.from(${root}.querySelectorAll('[role=option]')).some(row => row.textContent.includes('PDF page 2') && row.querySelector('.ls-match-reason')?.textContent === 'Related meaning · pdf page 2')`), Boolean, 'A paraphrase must find cached PDF body text and label the physical page');
  if (process.argv.includes('--timings')) {
    // Measure inside Chrome so polling and DevTools round trips are excluded.
    const timings = await evaluate(page, `(async () => {
      const root = ${root};
      const input = root.querySelector('input[type=search]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const samples = { keyword: [], document: [], semantic: [] };
      async function measure(kind, query, matches) {
        setter.call(input, query);
        const start = performance.now();
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        do {
          await new Promise(requestAnimationFrame);
          if (Array.from(root.querySelectorAll('[role=option]')).some(matches)) {
            samples[kind].push(Math.round(performance.now() - start));
            return;
          }
        } while (performance.now() - start < 4000);
        throw new Error('No timing result for ' + kind);
      }
      for (let i = 0; i < 10; i++) {
        await measure('keyword', 'stat231', row => row.textContent.includes('STAT_231') && !row.textContent.includes('PDF page'));
        await measure('document', 'permutation', row => row.textContent.includes('PDF page 2') && !row.textContent.includes('Related meaning'));
        await measure('semantic', 'ways to arrange distinct objects', row => row.textContent.includes('Related meaning · pdf page 2'));
      }
      return samples;
    })()`);
    console.log('Warm input to matching frame (ms)', JSON.stringify(timings));
  }
  await change('input[type=search]', 'permutation');
  await until(rows, text => text?.includes('PDF page 2') && text.includes('STAT_231'), 'Keyword results must still work after semantic passage retrieval');

  assert.equal(await evaluate(page, `${root}.querySelector('.ls-match-reason')?.textContent`), 'PDF text · page 2', 'Result must explain its PDF passage match');
  await new Promise(resolveWait => setTimeout(resolveWait, 500));
  const preview = await call('Page.captureScreenshot', { format: 'png' }, page);
  await writeFile(join(tmpdir(), 'spotlight-search-preview.png'), Buffer.from(preview.data, 'base64'));
  await change('[aria-label="Filter by course"]', '230');
  await until(rows, text => text?.includes('PDF page 2') && !text.includes('STAT_231'), 'Course filter must exclude STAT 231');
  const section = JSON.stringify(['230', 'Lecture notes / Instructor A']);
  await change('[aria-label="Filter by notes section"]', section);
  await change('[aria-label="Instructor for this notes section"]', 'Dr Example');
  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Save instructor').click()`);
  await until(() => evaluate(page, `${root}.querySelector('[aria-label="Filter by instructor"]')?.textContent`), text => text?.includes('Dr Example'), 'Saved instructor label must become a filter');
  await change('[aria-label="Filter by instructor"]', 'Dr Example');
  await until(rows, text => text?.includes('PDF page 2') && text.includes('Dr Example'), 'Instructor and notes filters must preserve page match');
  await change('[aria-label="Search source"]', 'LEARN');
  await change('[aria-label="Filter by course"]', '230');
  await change('[aria-label="Filter by notes section"]', section);
  await change('[aria-label="Filter by instructor"]', 'Dr Example');
  await evaluate(page, `Array.from(${root}.querySelectorAll('.ls-filter-modes button')).find(button => button.textContent === 'Documents').click()`);
  await evaluate(page, `Array.from(${root}.querySelectorAll('.ls-filter-modes button')).find(button => button.textContent === 'Recent').click()`);
  await evaluate(page, `${root}.querySelector('.ls-clear-filters').click()`);
  await until(rows, text => text?.includes('STAT_231') && text.includes('PDF page 2'), 'Clearing filters must restore results across courses');
  assert.deepEqual(await evaluate(page, `({
    query: ${root}.querySelector('input[type=search]').value,
    filters: Array.from(${root}.querySelectorAll('.ls-course-filter')).map(select => select.value),
    modes: Array.from(${root}.querySelectorAll('.ls-mode')).slice(-2).map(button => button.getAttribute('aria-pressed')),
    focused: ${root}.activeElement === ${root}.querySelector('input[type=search]'),
    clearVisible: Boolean(${root}.querySelector('.ls-clear-filters'))
  })`), { query: 'permutation', filters: ['', '', '', ''], modes: ['false', 'false'], focused: true, clearVisible: false });
  await change('[aria-label="Filter by course"]', '230');
  await change('[aria-label="Filter by notes section"]', section);
  await change('[aria-label="Filter by instructor"]', 'Dr Example');
  await until(rows, text => text?.includes('Dr Example') && !text.includes('STAT_231'), 'Filters must still work after clearing');

  await evaluate(page, `${root}.querySelector('input[type=search]').focus()`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
  const opened = await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__pdfTestOpened }))[0].result;
  })()`);
  assert.equal(opened, `${origin}/content/enforced/230/notes.pdf#page=2`);
  const history = await until(() => evaluate(background, "chrome.storage.local.get('learnSpotlightIndexV1')"), saved => Object.keys(saved.learnSpotlightIndexV1.history).length === 1, 'Opening a page must record original-resource history');
  assert.equal(Object.keys(history.learnSpotlightIndexV1.history)[0], `${origin}:fixture-account:230:230`);
  assert.equal(history.learnSpotlightIndexV1.searches[0].query, 'permutation');
  await change('input[type=search]', '');
  await until(() => evaluate(page, `${root}.querySelector('[data-query]')?.textContent`),
    value => value === 'permutation', 'An opened search should appear with an empty input');
  await evaluate(page, `${root}.querySelector('input[type=search]').focus()`);
  for (const [key, windowsVirtualKeyCode] of [['ArrowUp', 38], ['Enter', 13]]) {
    for (const type of ['keyDown', 'keyUp']) {
      const text = type === 'keyDown' && key === 'Enter' ? '\r' : undefined;
      await call('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, text }, page);
    }
    if (key === 'ArrowUp') assert.equal(await evaluate(page, `${root}.activeElement?.textContent`), 'permutation');
  }
  await until(() => evaluate(page, `${root}.querySelector('input[type=search]').value`),
    value => value === 'permutation', 'ArrowUp and Enter should replay a recent query');
  await change('input[type=search]', '');
  await until(() => evaluate(page, `Boolean(${root}.querySelector('[aria-label="Remove search permutation"]'))`),
    Boolean, 'Remove recent query');
  await evaluate(page, `${root}.querySelector('[aria-label="Remove search permutation"]').click()`);
  await until(() => evaluate(page, `Boolean(${root}.querySelector('[data-query]'))`),
    visible => !visible, 'Removed query should disappear');
  await change('input[type=search]', 'permutation');
  await until(rows, text => text?.includes('PDF page 2'), 'Restore the PDF search');
  await evaluate(background, 'chrome.offscreen.closeDocument()');
  const stored = await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () =>
      chrome.runtime.sendMessage({ type: 'pdf-index', action: 'search', query: 'permutation', filters: { courseId: '230', instructor: 'Dr Example' } }) }))[0].result;
  })()`);
  assert.equal(stored.ok, true);
  assert.equal(stored.matches[0].pdfPage, 2);
  // Native OS accelerator delivery and idle-worker wake-up require a manual
  // Chrome check; the headless debug fixture cannot reliably exercise them.
  assert.equal(await evaluate(background, `(async () => {
    const toggleSpotlight = globalThis.__spotlightToggleForTest;
    if (!await toggleSpotlight()) throw new Error('Shortcut fallback did not resolve the focused tab');
    if (!await toggleSpotlight()) throw new Error('Shortcut fallback did not reopen');
    const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.getElementById('learn-spotlight-root')?.isSpotlightOpen() }))[0].result;
  })()`), true, 'Shortcut must resolve the focused tab when its event omits the tab');
  await new Promise(resolveWait => setTimeout(resolveWait, 350));
  assert.equal(await evaluate(page, `Boolean(${root}?.querySelector('[role=dialog]'))`), true);
  await evaluate(page, `${root}.querySelector('input[type=search]').focus()`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  await until(() => evaluate(page, `${root}.querySelector('input[type=search]').value`), value => value === '', 'First Escape must clear the search');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page);
  await until(() => evaluate(page, "!document.getElementById('learn-spotlight-root')"), Boolean, 'Escape must fully dispose the overlay');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'K', code: 'KeyK', modifiers: 12, windowsVirtualKeyCode: 75 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'K', code: 'KeyK', modifiers: 12, windowsVirtualKeyCode: 75 }, page);
  await until(() => evaluate(page, `Boolean(${root}?.querySelector('[role=dialog]'))`), Boolean, 'Tab-local Command Shift K must reopen a fully disposed overlay');
  assert.equal(await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    return globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`), true, 'Toolbar must invoke the installed controller independently of a local shortcut');
  await until(() => evaluate(page, "!document.getElementById('learn-spotlight-root')"), Boolean, 'Toolbar must fully close the locally opened overlay');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    return globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`);
  await until(() => evaluate(page, `Boolean(${root}?.querySelector('[role=dialog]'))`), Boolean, 'Toolbar must reopen through the installed controller');
  await evaluate(page, `${root}.querySelector('[aria-label="Search settings"] summary').click()`);
  await until(() => evaluate(page, `${root}.querySelector('.ls-pdf-courses')?.textContent`), text => text?.includes('1 indexed') && text.includes('STAT 230'), 'Course indexing counts must be displayed');
  assert.equal(await evaluate(page, `${root}.querySelectorAll('.ls-settings-group').length`), 3, 'Settings must group connected sources');
  await evaluate(page, `${root}.querySelector('.ls-settings-group > summary').click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('spotlightSettingsSection:learn')"), saved => saved['spotlightSettingsSection:learn'] === true, 'Expanding LEARN settings must save the section preference');
  await evaluate(page, `${root}.querySelectorAll('.ls-settings-group > summary')[1].click()`);
  await until(() => evaluate(background, "chrome.storage.local.get(['spotlightSettingsSection:learn', 'spotlightSettingsSection:websites'])"), saved => saved['spotlightSettingsSection:learn'] === true && saved['spotlightSettingsSection:websites'] === true, 'Section preferences must be saved independently');

  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Show diagnostics').click()`);
  const diagnosticText = await evaluate(page, `${root}.querySelector('[aria-label="Connection diagnostics"]').value`);
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { globalThis.__copiedDiagnosticReport = text; } } });
    } });
  })()`);
  await evaluate(page, `${root}.querySelector('[aria-label="Copy Connection diagnostics"]').click()`);
  await until(() => evaluate(page, `${root}.querySelector('[aria-label="Copy Connection diagnostics"]').closest('div').parentElement.textContent`), text => text.includes('Copied.'), 'Copy report must confirm success');
  const copiedDiagnosticText = await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.__copiedDiagnosticReport }))[0].result;
  })()`);
  assert.equal(copiedDiagnosticText, diagnosticText, 'Copy report must use exactly the displayed diagnostics');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { navigator.clipboard.writeText = async () => { throw new Error('Clipboard denied'); }; } });
  })()`);
  await evaluate(page, `${root}.querySelector('[aria-label="Copy Connection diagnostics"]').click()`);
  await until(() => evaluate(page, `${root}.querySelector('[aria-label="Copy Connection diagnostics"]').closest('div').parentElement.textContent`), text => text.includes('Report selected.'), 'Blocked clipboard access must offer manual copying');
  assert.equal(await evaluate(page, `(() => { const report = ${root}.querySelector('[aria-label="Connection diagnostics"]'); return report.selectionStart === 0 && report.selectionEnd === report.value.length; })()`), true);
  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Hide diagnostics').click()`);
  await evaluate(page, `(() => { const shadow = ${root}; shadow.querySelector('.ls-settings-body').scrollTop = 0; shadow.querySelector('.ls-search-connection').scrollTop = 0; })()`);
  const settingsWheel = await evaluate(page, `(() => {
    const panel = ${root}.querySelector('.ls-settings-body');
    const bounds = panel.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + 65, pageScroll: window.scrollY };
  })()`);
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: settingsWheel.x, y: settingsWheel.y }, page);
  await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: settingsWheel.x, y: settingsWheel.y, deltaX: 0, deltaY: 180 }, page);
  await until(() => evaluate(page, `${root}.querySelector('.ls-settings-body').scrollTop`), top => top > 0, 'Wheel and trackpad events must scroll hovered Settings');
  assert.equal(await evaluate(page, 'window.scrollY'), settingsWheel.pageScroll, 'Settings scrolling must not move the page behind Spotlight');
  await evaluate(page, `(() => { const panel = ${root}.querySelector('.ls-settings-body'); panel.scrollTop = 0; })()`);
  await evaluate(page, `Array.from(${root}.querySelectorAll('.ls-pdf-course')).find(row => row.textContent.includes('STAT 230')).querySelector('button').click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('pdfPinnedCourses:fixture-account')"), saved => saved['pdfPinnedCourses:fixture-account']?.includes('230'), 'Pinning must save the course per account');
  await evaluate(page, `Array.from(${root}.querySelectorAll('.ls-pdf-course')).find(row => row.textContent.includes('STAT 230')).querySelectorAll('button')[1].click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('pdfIndexCourses:fixture-account')"), saved => saved['pdfIndexCourses:fixture-account']?.join() === '230', 'Prioritization must save course selection');
  await until(() => evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => chrome.runtime.sendMessage({ type: 'pdf-index', action: 'status' }) }))[0].result;
  })()`), result => result.documents.length === 2, 'Indexing a selected course must not clear other cached text unnecessarily');
  // Remove one fixture document to exercise incomplete coverage and download retries.
  await evaluate(background, `(async () => {
    const db = await new Promise(resolve => { const request = indexedDB.open('spotlight-pdf-v1', 1); request.onsuccess = () => resolve(request.result); });
    await new Promise((resolve, reject) => { const tx = db.transaction('documents', 'readwrite'); const store = tx.objectStore('documents'); const request = store.getAll(); request.onsuccess = () => { for (const document of request.result) if (document.id.includes(':231:')) store.delete(document.id); }; tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close(); await chrome.storage.local.set({ pdfCacheRevision: crypto.randomUUID() });
  })()`);
  await change('[aria-label="Filter by course"]', '231');
  await until(() => evaluate(page, `${root}.querySelector('.ls-coverage')?.textContent`), text => text?.includes('0 of 1'), 'A course whose PDF text was removed must show incomplete coverage');
  await change('[aria-label="Filter by course"]', '230');
  failSecondPdf = true;
  delaySecondPdf = 1500;
  await evaluate(page, `${root}.querySelector('[aria-label="Index documents for STAT 231 Fall 2026"]').click()`);
  await evaluate(page, `${root}.querySelector('[aria-label="Index documents for STAT 230 Fall 2026"]').click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('pdfIndexProgressV1')"), saved => Object.entries(saved.pdfIndexProgressV1?.entries || {}).some(([id, entry]) => id.includes(':231:') && entry.state === 'pending'), 'An unfinished download must have a saved progress record');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`);
  await until(() => evaluate(page, "!document.getElementById('learn-spotlight-root')"), Boolean, 'Close must interrupt the unfinished download');
  const interruptedDownloads = requested.filter(url => url.includes('/231/notes.pdf')).length;
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`);
  await until(async () => requested.filter(url => url.includes('/231/notes.pdf')).length, count => count > interruptedDownloads, 'Reopening must resume the unfinished PDF download');
  await until(() => evaluate(page, `${root}.querySelector('.ls-pdf-courses')?.textContent`), text => text?.includes('1 failed') && text.includes('Retry week_02.pdf'), 'Failed PDF must show its error and individual retry');
  await until(() => evaluate(page, `${root}.querySelector('.ls-settings-group').open`), Boolean, 'LEARN settings must restore after the overlay is disposed and reopened');
  await evaluate(page, `${root}.querySelector('.ls-settings-group > summary').click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('spotlightSettingsSection:learn')"), saved => saved['spotlightSettingsSection:learn'] === false, 'Collapsing a section must save the closed state');
  delaySecondPdf = 0;
  const failedDownloads = requested.filter(url => url.includes('/231/notes.pdf')).length;
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`);
  await until(() => evaluate(page, "!document.getElementById('learn-spotlight-root')"), Boolean, 'Close must dispose the failed-file UI');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    await globalThis.__spotlightToggleForTest(tab, chrome, 'toolbar');
  })()`);
  await until(() => evaluate(page, `${root}?.querySelector('.ls-pdf-courses')?.textContent`), text => text?.includes('1 failed') && text.includes('Retry week_02.pdf'), 'Failure must survive complete overlay disposal and reopen');
  await until(() => evaluate(page, `${root}?.textContent`), text => text?.includes('0 of 1 documents in this scope indexed.'), 'Reopened indexing must finish without automatically retrying a saved failure');
  assert.equal(requested.filter(url => url.includes('/231/notes.pdf')).length, failedDownloads, 'Saved failures must not be downloaded again without an explicit retry');
  await evaluate(page, `${root}.querySelector('[aria-label="Search settings"] summary').click()`);
  failSecondPdf = false;
  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Retry week_02.pdf').click()`);
  await until(() => evaluate(page, `${root}.querySelector('.ls-pdf-courses')?.textContent`), text => !text?.includes('1 failed') && !text?.includes('Retry week_02.pdf'), 'Individual retry must clear a resolved failure');
  await until(() => evaluate(page, `Array.from(${root}.querySelectorAll('.ls-pdf-course')).find(row => row.textContent.includes('STAT 231'))?.textContent`), text => text?.includes('1 indexed'), 'Retried PDF must actually finish indexing');
  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'All courses / follow search filters').click()`);
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => chrome.runtime.sendMessage({ type: 'learn-index', action: 'clear' }) });
  })()`);
  const remaining = await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => chrome.runtime.sendMessage({ type: 'pdf-index', action: 'status' }) }))[0].result;
  })()`);
  assert.equal(remaining.documents.length, 0);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal(new Set(requested.filter(url => url.endsWith('notes.pdf'))).size, 2, 'Blur cancellation may retry a PDF, but must not expand its scope');
  const externalRoot = 'https://student.cs.uwaterloo.ca/~cs246/F26/';
  await call('Fetch.enable', { patterns: [{ urlPattern: 'https://student.cs.uwaterloo.ca/*', requestStage: 'Request' }] }, background);
  await call('Page.navigate', { url: `${origin}/d2l/home/246` }, page);
  await until(() => evaluate(page, 'document.body?.textContent'), text => text?.includes('CS 246 does NOT use LEARN'), 'External course notice must render');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/d2l/home/246');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.open = url => { window.__pdfTestOpened = url; }; } });
  })()`);
  await until(() => evaluate(page, `${root}?.textContent`), text => text?.includes('CS 246 · Course website detected'), 'Course home link must be automatically discovered');
  const detected = await evaluate(background, "chrome.storage.local.get('learnSpotlightIndexV1')");
  assert.equal(detected.learnSpotlightIndexV1.courseSites.length, 1, 'Previous-term site must not be detected');
  await until(() => evaluate(page, `${root}?.querySelector('[aria-label="Course website access"]')?.textContent`), text => text?.includes('Include CS 246') && text.includes('student.cs.uwaterloo.ca'), 'Detected site must automatically offer access with its address');
  const includeButton = await evaluate(page, `(() => {
    const button = Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Allow and index');
    const bounds = button.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, disabled: button.disabled };
  })()`);
  assert.equal(includeButton.disabled, false);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: includeButton.x, y: includeButton.y, button: 'left', clickCount: 1 }, page);
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: includeButton.x, y: includeButton.y, button: 'left', clickCount: 1 }, page);
  await until(() => evaluate(page, `${root}?.textContent`), text => text?.includes('5 website pages indexed.'), 'Optional-permission inclusion must index term-local pages');
  await change('input[type=search]', 'cs246 late policy');
  await until(rows, text => text?.includes('Lates') && text.includes('Late submissions'), 'Page body search must show late-policy passage');
  await change('[aria-label="Search source"]', 'Website');
  await change('[aria-label="Filter by course"]', '246');
  await until(rows, text => text?.includes('Lates'), 'Website and course filters must retain section match');
  await evaluate(page, `${root}.querySelector('input[type=search]').focus()`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
  assert.equal(await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/d2l/home/246');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__pdfTestOpened }))[0].result;
  })()`), `${externalRoot}assignments.shtml#lates`);
  await change('input[type=search]', 'cs246 official outline');
  await until(rows, text => text?.includes('Linked reference'), 'Official outline reference must be searchable');
  assert.ok(await evaluate(page, `${root}.querySelector('[role=listbox]').textContent.includes('destination contents not searched')`), 'References must explain that destination contents were not searched');
  assert.ok(!requested.some(url => url.startsWith('https://outline.uwaterloo.ca/')), 'Reference must open as a link rather than crawling another site');
  await evaluate(page, `${root}.querySelector('[aria-label="Search settings"] summary').click()`);
  assert.equal(await evaluate(page, `${root}.querySelector('[aria-label="Search settings"]').open`), true, 'Settings must open on demand');
  await evaluate(page, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Remove website data').click()`);
  await until(() => evaluate(background, "chrome.storage.local.get('learnSpotlightIndexV1')"), saved => saved.learnSpotlightIndexV1.siteResources?.length === 0, 'Removing website data must remove searchable passages');
  await call('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, requestStage: 'Request' }] }, background);
  const { targetId: crossTab } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId: crossPage } = await call('Target.attachToTarget', { targetId: crossTab, flatten: true });
  await call('Runtime.enable', {}, crossPage);
  await call('Fetch.enable', { patterns: [{ urlPattern: 'https://example.test/*', requestStage: 'Request' }] }, crossPage);
  await call('Page.navigate', { url: 'https://example.test/' }, crossPage);
  await until(() => evaluate(crossPage, 'document.body?.textContent'), Boolean, 'Other tab must load');
  await call('Page.bringToFront', {}, crossPage);
  loggedOut = true;
  sessionDelay = 700;
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === 'https://example.test/');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
  })()`);
  await until(() => evaluate(crossPage, `Boolean(${root}?.querySelector('input[type=search]'))`), Boolean, 'Other-tab Spotlight must open');
  await evaluate(crossPage, `(() => {
    const input = ${root}.querySelector('input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'stat230');
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  })()`);
  const crossRows = () => evaluate(crossPage, `${root}?.querySelectorAll('[role=option]').length`);
  assert.equal(await crossRows(), 0, 'Cached resources must be hidden while session verification is pending');
  await until(() => evaluate(crossPage, `${root}?.textContent`), text => text?.includes('Sign in to LEARN'), 'Logged-out cross-tab check must request sign-in');
  assert.equal(await crossRows(), 0, 'Logged-out users must not see cached keyword or PDF results');
  loggedOut = false;
  await evaluate(crossPage, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Check LEARN login').click()`);
  assert.equal(await crossRows(), 0, 'Retry must keep cached results hidden until verification succeeds');
  await until(crossRows, count => count > 0, 'Confirmed login must unlock saved resources on a different tab');
  const { targetId: newTab } = await call('Target.createTarget', { url: 'chrome://newtab/' });
  const { sessionId: newTabPage } = await call('Target.attachToTarget', { targetId: newTab, flatten: true });
  await call('Page.bringToFront', {}, newTabPage);
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (!tab || !await globalThis.__spotlightToggleForTest({ ...tab, url: 'chrome://newtab/' }, chrome, 'toolbar')) throw new Error('New tab fallback failed');
  })()`);
  const standaloneTarget = await until(() => call('Target.getTargets'), targets => targets.targetInfos.some(target => target.url === `chrome-extension://${id}/spotlight.html`), 'Restricted page must open a standalone Spotlight window');
  const standaloneInfo = standaloneTarget.targetInfos.find(target => target.url === `chrome-extension://${id}/spotlight.html`);
  const { sessionId: standalonePage } = await call('Target.attachToTarget', { targetId: standaloneInfo.targetId, flatten: true });
  await call('Runtime.enable', {}, standalonePage);
  await until(() => evaluate(standalonePage, `${root}?.textContent`), text => text?.includes('LEARN login confirmed'), 'Standalone window must verify login through the shared broker');
  await evaluate(standalonePage, `(() => {
    const input = ${root}.querySelector('input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'stat230');
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  })()`);
  await until(() => evaluate(standalonePage, `${root}?.querySelectorAll('[role=option]').length`), count => count > 0, 'Standalone window must search the shared course index');
  await evaluate(standalonePage, `(() => {
    const input = ${root}.querySelector('input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'permutation');
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  })()`);
  await until(() => evaluate(standalonePage, `${root}?.querySelector('[role=listbox]')?.textContent`), text => text?.includes('PDF page 2'), 'Standalone window must search the shared PDF cache');
  await new Promise(resolveWait => setTimeout(resolveWait, 400));
  const standalonePreview = await call('Page.captureScreenshot', { format: 'png' }, standalonePage);
  await writeFile(join(tmpdir(), 'spotlight-standalone-preview.png'), Buffer.from(standalonePreview.data, 'base64'));
  await evaluate(background, `(async () => {
    await globalThis.__spotlightToggleForTest({ id: 0, url: 'chrome://newtab/' }, chrome, 'command');
  })()`);
  const allTargets = await call('Target.getTargets');
  assert.equal(allTargets.targetInfos.filter(target => target.url === `chrome-extension://${id}/spotlight.html`).length, 1, 'Repeated fallback must reuse the search window');
  // Fill the real IndexedDB cache, making the pinned course the oldest entry.
  const policySetup = await evaluate(background, `(async () => {
    const key = 'learnSpotlightIndexV1';
    const index = (await chrome.storage.local.get(key))[key];
    const seeds = Array.from({ length: 98 }, (_, number) => ({ id: 'cache-seed-' + number, courseId: '231', course: 'STAT 231', type: 'PDF', title: 'Cache fixture', pdfUrl: '${origin}/content/cache-' + number + '.pdf' }));
    const incoming = { id: 'cache-new', courseId: '230', course: 'STAT 230', type: 'PDF', title: 'New lecture notes', pdfUrl: '${origin}/content/cache-new.pdf' };
    await chrome.storage.local.set({ [key]: { ...index, resources: [...index.resources, ...seeds, incoming] }, ['pdfPinnedCourses:' + index.accountId]: ['230'] });
    const db = await new Promise(resolve => { const request = indexedDB.open('spotlight-pdf-v1', 1); request.onsuccess = () => resolve(request.result); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('documents', 'readwrite'); const store = tx.objectStore('documents');
      const read = store.getAll(); read.onsuccess = () => { for (const document of read.result) if (document.id.includes(':230:')) store.put({ ...document, lastUsedAt: 0, indexedAt: 0 }); };
      seeds.forEach((resource, number) => store.put({ id: resource.id, accountId: index.accountId, revision: JSON.stringify([resource.pdfUrl, resource.modifiedAt]), pages: [{ page: 1, text: 'fixture' }], chars: 7, totalPages: 1, emptyPages: 0, partial: false, lastUsedAt: number + 1 }));
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { accountId: index.accountId, generation: index.generation };
  })()`);
  const policyResult = await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/d2l/home/246');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: payload => chrome.runtime.sendMessage(payload), args: [${JSON.stringify({ type: 'pdf-index', action: 'extract', requestId: 'retention-check', resourceId: 'cache-new', ...policySetup, bytes: Buffer.from(pdfBytes).toString('base64') })}] }))[0].result;
  })()`);
  assert.equal(policyResult.ok, true, 'A full cache must automatically make space');
  const retained = await evaluate(standalonePage, "chrome.runtime.sendMessage({ type: 'pdf-index', action: 'status' })");
  assert.equal(retained.documents.length, 100);
  assert.ok(retained.documents.some(document => document.id.includes(':230:')), 'Old pinned text must survive replacement');
  assert.ok(retained.documents.some(document => document.id === 'cache-new'));
  assert.ok(!retained.documents.some(document => document.id === 'cache-seed-0'), 'Oldest unpinned text must be replaced');
  assert.equal(retained.progress['cache-seed-0'].state, 'evicted', 'Replaced text must be tracked to prevent repeated automatic downloads');
  // Discover modern Office files through the real TOC -> download -> offscreen
  // -> IndexedDB pipeline, including a topic that needs the file API fallback.
  officeEnabled = true;
  await evaluate(background, `(async () => {
    const key = 'learnSpotlightIndexV1', index = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: { ...index, updatedAt: null }, ['pdfIndexCourses:' + index.accountId]: ['246'], pdfContentSearchEnabled: true });
  })()`);
  const { targetId: officeTab } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId: officePage } = await call('Target.attachToTarget', { targetId: officeTab, flatten: true });
  await call('Runtime.enable', {}, officePage);
  await call('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, requestStage: 'Request' }] }, officePage);
  await call('Page.navigate', { url: `${origin}/office-fixture` }, officePage);
  await until(() => evaluate(officePage, 'document.body?.textContent'), text => text?.includes('Office content search'), 'Office fixture must load');
  await evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/office-fixture');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/spotlight.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.open = url => { window.__officeOpened = url; }; } });
  })()`);
  await until(() => evaluate(officePage, `${root}?.textContent`), text => text?.includes('2 of 2 documents in this scope indexed.'), 'Office files must automatically download and index');
  await evaluate(officePage, `(() => {
    const input = ${root}.querySelector('input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'cs246 permutation');
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  })()`);
  const officeRows = await until(() => evaluate(officePage, `${root}?.querySelector('[role=listbox]')?.textContent`), text => text?.includes('Slide 2') && text.includes('Paragraphs 1–2'), 'Both Office formats must match body text despite generic titles');
  assert.ok(!officeRows.includes('PDF page'), 'Office passage labels must never claim PDF pages');
  const selectedTitle = await evaluate(officePage, `${root}.querySelector('.ls-row.is-selected .ls-row-title').textContent`);
  await evaluate(officePage, `${root}.querySelector('.ls-search-within').click()`);
  await until(() => evaluate(officePage, `${root}.querySelector('.ls-document-scope strong')?.textContent`), title => title === selectedTitle, 'Search within must identify the selected original document');
  assert.equal(await evaluate(officePage, `${root}.querySelector('input[type=search]').value`), '', 'Entering document scope starts a new content query');
  assert.equal(await evaluate(officePage, `${root}.activeElement === ${root}.querySelector('input[type=search]')`), true, 'Entering document scope focuses search');
  await until(() => evaluate(officePage, `${root}.querySelector('.ls-coverage')?.textContent`), text => text?.includes('1 of 1'), 'Coverage must follow the selected document');
  async function officeQuery(query) {
    await evaluate(officePage, `(() => {
      const input = ${root}.querySelector('input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    })()`);
  }
  await officeQuery('permutation');
  await until(() => evaluate(officePage, `Array.from(${root}.querySelectorAll('[role=option] .ls-row-title')).map(row => row.textContent)`), titles => titles.length > 0 && titles.every(title => title === selectedTitle), 'Keyword matches must stay inside one document even when another file in the same course matches');
  await evaluate(officePage, `${root}.querySelector('[aria-label="Clear search query"]').click()`);
  assert.equal(await evaluate(officePage, `${root}.querySelector('input[type=search]').value`), '');
  assert.equal(await evaluate(officePage, `${root}.querySelector('.ls-document-scope strong').textContent`), selectedTitle, 'Clearing the query must preserve document scope');
  assert.equal(await evaluate(officePage, `${root}.activeElement === ${root}.querySelector('input[type=search]')`), true, 'Clearing the query must return focus to search');
  await officeQuery('ways to arrange distinct objects');
  await until(() => evaluate(officePage, `Array.from(${root}.querySelectorAll('[role=option]')).some(row => row.querySelector('.ls-match-reason')?.textContent.startsWith('Related meaning'))`), Boolean, 'Meaning matches must work inside the selected document');
  assert.equal(await evaluate(officePage, `Array.from(${root}.querySelectorAll('[role=option] .ls-row-title')).every(row => row.textContent === ${JSON.stringify(selectedTitle)})`), true, 'Meaning matches cannot escape document scope');
  await evaluate(officePage, `${root}.querySelector('[aria-label="Clear document scope"]').click()`);
  assert.equal(await evaluate(officePage, `${root}.querySelector('input[type=search]').value`), 'ways to arrange distinct objects', 'Clearing document scope preserves the new query');
  await officeQuery('cs246 permutation');
  await until(() => evaluate(officePage, `${root}.querySelector('[role=listbox]').textContent`), text => text.includes('Slide 2') && text.includes('Paragraphs 1–2'), 'Clearing scope restores matches from both Office files');
  await evaluate(officePage, `${root}.querySelector('.ls-search-within').click()`);
  await officeQuery('permutation');
  await evaluate(officePage, `${root}.querySelector('.ls-clear-filters').click()`);
  assert.equal(await evaluate(officePage, `Boolean(${root}.querySelector('.ls-document-scope'))`), false, 'Clear filters must also remove document scope');
  assert.equal(await evaluate(officePage, `${root}.querySelector('input[type=search]').value`), 'permutation');
  await officeQuery('cs246 permutation');
  await until(() => evaluate(officePage, `${root}.querySelector('[role=listbox]').textContent`), text => text.includes('Slide 2') && text.includes('Paragraphs 1–2'), 'Search still works after all filters are cleared');
  await officeQuery('cs246 type:pptx "permutation"');
  await until(() => evaluate(officePage, `${root}.querySelector('[role=listbox]').textContent`),
    text => text.includes('Slide 2') && !text.includes('Paragraphs'), 'Type and phrase filters must narrow Office matches');
  await evaluate(officePage, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Quick Look').click()`);
  await until(() => evaluate(officePage, `${root}.querySelector('.ls-preview')?.textContent`),
    text => text?.includes('ordered arrangement') && !text.includes('Loading preview') && !text.includes('unavailable'), 'Preview should show saved slide text');
  await evaluate(officePage, `Array.from(${root}.querySelectorAll('button')).find(button => button.textContent === 'Close preview').click()`);
  await officeQuery('cs246 permutation');
  await until(() => evaluate(officePage, `${root}.querySelector('[role=listbox]').textContent`),
    text => text.includes('Slide 2') && text.includes('Paragraphs 1–2'), 'Removing operators restores both files');

  await until(() => evaluate(officePage, `Array.from(${root}.querySelectorAll('.ls-settings-group')).map(section => section.open).join(',')`), value => value === 'false,true,false', 'A new tab must restore each saved settings section independently');

  // Verify the refreshed layout at desktop and narrow viewport sizes.
  for (const width of [1280, 390]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false }, officePage);
    await until(() => evaluate(officePage, `(() => {
      const panel = ${root}.querySelector('.ls-panel').getBoundingClientRect();
      const results = ${root}.querySelector('.ls-results').getBoundingClientRect();
      return panel.left >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight && results.height > 100;
    })()`), Boolean, 'Search results must stay visible within the viewport');
    if (process.env.SPOTLIGHT_UI_SCREENSHOT) {
      const shot = await call('Page.captureScreenshot', { format: 'png' }, officePage);
      await writeFile(`${process.env.SPOTLIGHT_UI_SCREENSHOT}-${width}.png`, Buffer.from(shot.data, 'base64'));
    }
  }
  await call('Emulation.clearDeviceMetricsOverride', {}, officePage);

  await evaluate(officePage, `${root}.querySelector('[role=option]').click()`);
  const officeOpened = await until(() => evaluate(background, `(async () => {
    const tab = (await chrome.tabs.query({})).find(tab => tab.url === '${origin}/office-fixture');
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__officeOpened }))[0].result;
  })()`), Boolean, 'Office match must open its LEARN viewer');
  assert.match(officeOpened, /\/d2l\/le\/content\/246\/viewContent\/246[12]\/View$/);
  assert.ok(requested.some(url => url.includes('/246/content/topics/2461/file?stream=true')), 'PowerPoint must use its streaming topic endpoint');
  assert.ok(requested.some(url => url.includes('/246/notes.docx')), 'Word must use the supplied course content URL');
  if (ocrPdfBytes) await checkRealOcr(`${origin}/office-fixture`);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  console.log(JSON.stringify({ automaticExtraction: 'passed', quickLook: 'passed', pageSnippets: 'passed', semanticPassageUi: 'passed', courseSectionInstructorFilters: 'passed',
    keyboardPageOpening: opened, officeAutomaticExtraction: 'passed', searchWithinDocument: 'passed', officeSlideAndParagraphMatches: 'passed', officeViewerOpening: officeOpened, originalResourceHistory: 'passed', offscreenRestartPersistence: 'passed',
    interruptedExitReopening: 'passed', tabSwitchReopening: 'passed', focusedTabFallback: 'passed', fullyClosedLocalShortcutReopening: 'passed', automaticLearnShortcut: 'passed', clearLearnData: 'passed',
    courseSiteDiscovery: 'passed', websiteIndexing: 'passed', websiteSectionOpening: 'passed', websiteRemoval: 'passed', crossTabLoginGate: 'passed', standaloneNewTabSearch: 'passed', collapsedSettings: 'passed', clearActiveFilters: 'passed', rememberedSettingsSections: 'passed', settingsWheelScrolling: 'passed', coursePdfPrioritization: 'passed', persistentPdfFailures: 'passed', individualPdfRetry: 'passed', browserErrors: 0 }, null, 2));
  }
} finally {
  browser.kill();
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Browser check closed.')); }
  pending.clear();
  await browserClosed;
  await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
