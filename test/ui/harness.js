'use strict';
/**
 * Test-harness stand-in for the VS Code webview messaging API.
 *
 * The real page provides `acquireVsCodeApi()`; here we record every message the
 * viewer sends to the extension and let tests inject messages from the extension
 * side via `window.__harness`.
 */
(function () {
  const posted = [];

  window.acquireVsCodeApi = function () {
    return {
      postMessage: (msg) => {
        posted.push(msg);
        window.dispatchEvent(new CustomEvent('__vscode-message', { detail: msg }));
      },
      getState: () => null,
      setState: () => {}
    };
  };

  window.__harness = {
    /** All messages posted to the extension so far (optionally since `mark`). */
    messages(mark) {
      return mark === undefined ? posted.slice() : posted.slice(mark);
    },
    /** Current length of the posted-message log, for delta assertions. */
    mark() {
      return posted.length;
    },
    /** Simulate a message arriving from the extension host. */
    send(msg) {
      window.dispatchEvent(new MessageEvent('message', { data: msg }));
    },
    /** Latest viewport transform values as plain numbers. */
    transform() {
      const raw = document.getElementById('viewport').getAttribute('transform') || '';
      const m = /translate\(([-\d.]+),\s*([-\d.]+)\)\s*scale\(([-\d.]+)\)/.exec(raw);
      return m ? { tx: parseFloat(m[1]), ty: parseFloat(m[2]), scale: parseFloat(m[3]) } : null;
    }
  };
})();