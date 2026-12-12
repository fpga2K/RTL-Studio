'use strict';
/**
 * Shared Playwright helpers for the schematic viewer suites.
 *
 * Every suite drives the same production webview DOM through test/ui/harness.html and
 * needs the same interaction primitives: SVG hit-target resolution (SVG containers have
 * no fill, so Playwright's default check would keep retrying), path-walking net clicks,
 * and synthetic mouse button events (Playwright cannot synthesize buttons 3/4).
 */

const fs = require('fs');
const path = require('path');
const { expect } = require('@playwright/test');

const HARNESS_URL = 'file://' + path.join(__dirname, 'harness.html');
const VIEWER_CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'webview.css'), 'utf8');

/**
 * Load the viewer with a graph.
 * @param {object|string} graphOrName Graph object, or a key into `options.graphs`.
 * @param {{ graphs?: object, graph?: object }} options
 */
async function openViewer(page, graphOrName, options = {}) {
  const graphs = options.graphs || {};
  const graph = options.graph || (typeof graphOrName === 'string' ? graphs[graphOrName] : graphOrName);
  if (!graph) throw new Error(`openViewer: no graph for "${graphOrName}"`);
  await page.goto(HARNESS_URL);
  await page.evaluate((css) => {
    document.getElementById('webviewStyles').textContent = css;
  }, VIEWER_CSS);
  await page.evaluate(({ graph, options }) => {
    window.__harness.send({
      type: 'renderGraph',
      graph,
      breadcrumbs: options.breadcrumbs || [graph.moduleName],
      canGoBack: Boolean(options.canGoBack),
      canGoForward: Boolean(options.canGoForward)
    });
  }, { graph, options });
  await settle(page);
  return graph;
}

/** Wait two animation frames so rAF-driven fitToView has applied its transform. */
async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

async function messages(page) {
  return page.evaluate(() => window.__harness.messages());
}

async function messageCount(page) {
  return page.evaluate(() => window.__harness.mark());
}

async function sentSince(page, mark) {
  return page.evaluate((m) => window.__harness.messages(m), mark);
}

async function transform(page) {
  return page.evaluate(() => window.__harness.transform());
}

async function inspectorText(page) {
  return (await page.locator('#inspectorText').textContent()).trim();
}

/**
 * Find a point inside an SVG element's bounding box where the element (or one of
 * its children) is the top-most hit target, then dispatch the raw mouse events.
 *
 * SVG containers have no fill and labels/paths overlap, so Playwright's default
 * hit-target check would keep retrying; this mirrors what a user does.
 */
async function svgClickPoint(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const steps = 5;
    const candidates = [{ x: r.left + r.width / 2, y: r.top + r.height / 2 }];
    for (let i = 1; i <= steps; i += 1) {
      for (let j = 1; j <= steps; j += 1) {
        candidates.push({ x: r.left + (r.width * i) / (steps + 1), y: r.top + (r.height * j) / (steps + 1) });
      }
    }
    for (const p of candidates) {
      const top = document.elementFromPoint(p.x, p.y);
      if (top && (top === el || el.contains(top))) return p;
    }
    return null;
  }, selector);
}

async function clickSvgElement(page, selector) {
  const point = await svgClickPoint(page, selector);
  expect(point, `no clickable point found inside ${selector}`).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}

async function dblClickSvgElement(page, selector) {
  const point = await svgClickPoint(page, selector);
  expect(point, `no clickable point found inside ${selector}`).not.toBeNull();
  await page.mouse.dblclick(point.x, point.y);
}

/**
 * Click a net by walking its wire/hit paths and picking a point that resolves back
 * to the same net group. Thin strokes make a plain bounding-box click unreliable.
 */
async function clickNet(page, netId) {
  const point = await page.evaluate((id) => {
    const group = Array.from(document.querySelectorAll('.net-group')).find(n => n.getAttribute('data-id') === id);
    if (!group) return null;
    for (const el of group.querySelectorAll('path')) {
      if (typeof el.getTotalLength !== 'function') continue;
      const len = el.getTotalLength();
      if (!len) continue;
      const ctm = el.getScreenCTM();
      for (let i = 0; i <= 60; i += 1) {
        const p = el.getPointAtLength((len * i) / 60);
        const pt = new DOMPoint(p.x, p.y).matrixTransform(ctm);
        const top = document.elementFromPoint(pt.x, pt.y);
        if (top && group.contains(top)) return { x: pt.x, y: pt.y };
      }
    }
    return null;
  }, netId);

  expect(point, `no clickable point found on net ${netId}`).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}

/** Dispatch a synthetic mouse button event (Playwright cannot synthesize buttons 3/4). */
async function dispatchMouseButton(page, button, type = 'mouseup') {
  await page.evaluate(({ button, type }) => {
    const evt = new MouseEvent(type, { button, bubbles: true, cancelable: true });
    (type === 'mousedown' ? window : document.body).dispatchEvent(evt);
  }, { button, type });
}

/** Ids of the clk/rst net groups that are currently visible (not hidden by the filter). */
async function visibleClkRstIds(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.net-group.clkrst-net'))
      .filter(el => !el.classList.contains('hidden'))
      .map(el => el.getAttribute('data-id'))
  );
}

/** Current label and pressed state of the clk/rst toggle. */
async function clkRstToggle(page) {
  const btn = page.locator('#btnClkRst');
  return { text: (await btn.textContent()).trim(), active: /active-toggle/.test((await btn.getAttribute('class')) || '') };
}

module.exports = {
  HARNESS_URL,
  VIEWER_CSS,
  visibleClkRstIds,
  clkRstToggle,
  openViewer,
  settle,
  messages,
  messageCount,
  sentSince,
  transform,
  inspectorText,
  svgClickPoint,
  clickSvgElement,
  dblClickSvgElement,
  clickNet,
  dispatchMouseButton
};
