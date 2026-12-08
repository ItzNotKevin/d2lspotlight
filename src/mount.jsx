import React from 'react';
import { createRoot } from 'react-dom/client';
import { LearnSpotlight } from './LearnSpotlight.jsx';
import { previewAssignments, previewCourses, previewResources } from './assignments/preview.js';
import { sampleResources } from './sampleResources.js';
import { Spotlight } from './Spotlight.jsx';
import css from './spotlight.css?inline';
import { extensionContextAlive } from './extension-context.js';

export function mountSpotlight(host, onExit = () => {}, { live = false, assignmentPreview = false } = {}) {
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css;
  const mount = document.createElement('div');
  shadow.append(style, mount);

  const root = createRoot(mount);
  const Component = live ? LearnSpotlight : Spotlight;
  let assignments = assignmentPreview ? previewAssignments() : undefined;
  const demoResources = assignmentPreview ? [...sampleResources, ...previewResources] : undefined;
  let open = true;
  let disposed = false;
  const contextCheck = live ? setInterval(() => {
    if (!extensionContextAlive()) destroy();
  }, 500) : null;

  function destroy() {
    if (disposed) return;
    disposed = true;
    clearInterval(contextCheck);
    // Let React finish the exit animation before unmounting its root.
    queueMicrotask(() => {
      root.unmount();
      host.remove();
      onExit();
    });
  }

  function close() {
    if (!open || disposed) return;
    if (live && !extensionContextAlive()) { destroy(); return; }
    open = false;
    render();
  }

  function finishClose() {
    // A delayed exit callback must not dispose a root reopened by the shortcut.
    if (!open) destroy();
  }

  function render() {
    const preview = assignmentPreview ? {
      assignments, courses: previewCourses, resources: demoResources,
      previewRefresh: () => { assignments = previewAssignments(assignments); render(); }
    } : {};
    root.render(<Component {...preview} isOpen={open} handleClose={close} onExited={finishClose} />);
  }

  function toggle() {
    if (disposed) return;
    if (live && !extensionContextAlive()) { destroy(); return; }
    if (open) close();
    else {
      open = true;
      render();
      // The input component stays mounted when an exit is interrupted.
      queueMicrotask(() => shadow.querySelector('input[type="search"]')?.focus());
    }
  }

  host.closeSpotlight = close;
  host.toggleSpotlight = toggle;
  host.isSpotlightOpen = () => open && !disposed;
  host.isSpotlightContextAlive = () => !disposed && (!live || extensionContextAlive());
  render();
  return { close, toggle };
}
