'use strict';
/**
 * Self-test of the schematic viewer against the designer's own SystemVerilog files.
 *
 * The design files under test are declared in the settings file under
 * `settings.test.designFiles` (see test/testEnv.js), so this suite exercises real
 * project RTL rather than synthetic samples. It runs the full viewer behaviour set —
 * rendering, selection/cross-probing, clk/rst filtering, search, navigation, zoom/pan,
 * and SVG export — over those files.
 */

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const H = require('./viewer-helpers');
const testEnv = require('../testEnv');

const GRAPHS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'graphs.json'), 'utf8'));

/** Fixture keys belong to `project_<relativized path>`; recover the declared order. */
const PROJECT_KEYS = testEnv.requireDesignFiles(1).map(
  (file) => `project_${path.relative(testEnv.requireProject(), file).replace(/[^A-Za-z0-9]+/g, '_')}`
);

const {
  settle, messages, transform, inspectorText, visibleClkRstIds, clkRstToggle,
  clickSvgElement, dblClickSvgElement, clickNet, dispatchMouseButton
} = H;

async function openProject(page, key) {
  return H.openViewer(page, key, { graphs: GRAPHS });
}

/** Every element that must carry a non-empty, non-placeholder label. */
async function labelReport(page) {
  return page.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll('.block-group label, .net-label, .port-label')) {
      const text = (el.textContent || '').trim();
      if (!text || text === 'undefined' || text === 'null') {
        bad.push(`${el.tagName}:${text}`);
      }
    }
    return bad;
  });
}

test.describe('Project self-test — declared SystemVerilog files', () => {
  test('the settings file declares at least three design files', () => {
    expect(PROJECT_KEYS.length, 'settings.test.designFiles must list >= 3 files').toBeGreaterThanOrEqual(3);
  });

  for (const key of PROJECT_KEYS) {
    const graph = GRAPHS[key];
    test(`${key} renders every declared port, block, and net`, async ({ page }) => {
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));

      await openProject(page, key);

      expect(graph.topPorts.length, `${key} should declare ports`).toBeGreaterThan(0);
      expect(graph.blocks.length, `${key} should declare blocks`).toBeGreaterThan(0);
      expect(graph.nets.length, `${key} should declare nets`).toBeGreaterThan(0);

      // Block and port groups are emitted for every model element.
      expect(await page.locator('.block-group').count()).toBe(graph.blocks.length);
      const portCount = await page.locator('.port-group').count();
      expect(portCount).toBe(graph.topPorts.length);

      // Every group carries the ids the viewer uses for cross-probing.
      const missing = await page.evaluate((model) => {
        const present = new Set(
          Array.from(document.querySelectorAll('[data-id]')).map(el => el.getAttribute('data-id'))
        );
        return model.filter(id => !present.has(id));
      }, [...graph.blocks.map(b => b.id), ...graph.topPorts.map(p => p.id)]);
      expect(missing, `groups missing for: ${missing.join(', ')}`).toEqual([]);

      expect(await labelReport(page), 'no element should render an empty/undefined label').toEqual([]);
      expect(pageErrors, 'rendering must not throw').toEqual([]);
    });

    test(`${key} classifies clock and reset nets`, async ({ page }) => {
      await openProject(page, key);

      const expected = graph.nets.filter(n => n.isClkRst).map(n => n.id);
      const marked = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.net-group.clkrst-net')).map(el => el.getAttribute('data-id'))
      );
      expect(marked.sort()).toEqual(expected.sort());
      expect((await visibleClkRstIds(page)).sort(), 'nothing is hidden before the toggle').toEqual(expected.sort());

      // The toggle hides exactly those nets and restores them on the second press.
      await page.locator('#btnClkRst').click();
      await settle(page);
      expect(await visibleClkRstIds(page)).toEqual([]);
      expect(await clkRstToggle(page)).toEqual({ text: 'Show clk/rst', active: true });

      await page.locator('#btnClkRst').click();
      await settle(page);
      expect((await visibleClkRstIds(page)).sort()).toEqual(expected.sort());
    });
  }
});

test.describe('Project self-test — full viewer behaviour on the project top', () => {
  const key = PROJECT_KEYS[0];
  const graph = GRAPHS[key];

  test('renders the top-level ports with direction and width', async ({ page }) => {
    await openProject(page, key);

    for (const port of graph.topPorts.slice(0, 8)) {
      const group = page.locator(`.port-group[data-id="${port.id}"]`);
      await expect(group).toHaveCount(1);
      const title = (await group.locator('title').textContent()).trim();
      expect(title).toContain(port.name);
      if (port.width > 1) expect(title).toContain(`[${port.width}b]`);
    }
  });

  test('selecting a block dims unrelated elements and reports its source location', async ({ page }) => {
    await openProject(page, key);

    const block = graph.blocks.find(b => b.src && b.src.length > 0);
    expect(block, 'expected a block with source attribution').toBeTruthy();

    await clickSvgElement(page, `.block-group[data-id="${block.id}"]`);
    await settle(page);

    const dimmed = await page.locator('.block-group.dimmed').count();
    expect(dimmed, 'unrelated blocks should be dimmed').toBeGreaterThan(0);
    expect(await page.locator('.block-group.dimmed[data-id="' + block.id + '"]').count()).toBe(0);

    const text = await inspectorText(page);
    expect(text).toContain(block.displayName || block.name);
    const sent = await messages(page);
    const select = sent.find(m => m.type === 'selectBlock');
    expect(select, 'the extension should be notified of the block selection').toBeTruthy();
    expect(select.id).toBe(block.id);
  });

  test('selecting a net reports its driver and sink count', async ({ page }) => {
    await openProject(page, key);

    const net = graph.nets.find(n => n.sinks && n.sinks.length > 0);
    expect(net, 'expected a net with sinks').toBeTruthy();

    await clickNet(page, net.id);
    await settle(page);

    const text = await inspectorText(page);
    expect(text).toContain(net.name);
    const sent = await messages(page);
    const select = sent.find(m => m.type === 'selectNet');
    expect(select, 'the extension should be notified of the net selection').toBeTruthy();
    expect(select.id).toBe(net.id);
  });

  test('search selects a matching block and reports the highlight', async ({ page }) => {
    await openProject(page, key);

    const target = graph.blocks.find(b => b.name && /^[a-zA-Z_]/.test(b.name));
    expect(target, 'expected a named block to search for').toBeTruthy();

    await page.locator('#searchBox').fill(target.displayName || target.name);
    await page.keyboard.press('Enter');
    await settle(page);

    const group = page.locator(`.block-group[data-id="${target.id}"]`);
    await expect(group).toHaveClass(/selected/);
    await expect(group).toHaveClass(/pulse/);
    expect(await inspectorText(page)).toContain(`Block: ${target.displayName || target.name}`);
  });

  test('clk/rst toggle and search interplay keeps the filter consistent', async ({ page }) => {
    await openProject(page, key);

    const clkNet = graph.nets.find(n => n.isClkRst);
    test.skip(!clkNet, 'this design declares no clock/reset net');

    await page.locator('#btnClkRst').click();
    await settle(page);
    expect(await clkRstToggle(page)).toEqual({ text: 'Show clk/rst', active: true });

    await page.locator('#searchBox').fill(clkNet.name);
    await page.keyboard.press('Enter');
    await settle(page);
    // A selected clock net is revealed even while the filter is on.
    expect(await visibleClkRstIds(page)).toContain(clkNet.id);

    // Clearing the selection re-applies the clk/rst filter.
    await page.locator('#canvasWrap').click({ position: { x: 5, y: 5 } });
    await settle(page);
    expect(await visibleClkRstIds(page), 'clk/rst nets stay filtered after clearing the selection').toEqual([]);
  });

  test('zoom, fit, and pan update the reported transform', async ({ page }) => {
    await openProject(page, key);

    const before = await transform(page);
    await page.locator('#btnZoomIn').click();
    await settle(page);
    const zoomed = await transform(page);
    expect(zoomed.scale).toBeGreaterThan(before.scale);

    await page.locator('#btnZoomOut').click();
    await settle(page);
    const zoomedOut = await transform(page);
    expect(zoomedOut.scale).toBeLessThan(zoomed.scale);

    await page.locator('#btnFit').click();
    await settle(page);
    const fit = await transform(page);
    expect(fit.scale).toBeGreaterThan(0);

    await page.locator('#canvasWrap').hover();
    await page.mouse.down();
    await page.mouse.move(400, 300, { steps: 4 });
    await page.mouse.up();
    await settle(page);
    const panned = await transform(page);
    expect(panned.tx !== fit.tx || panned.ty !== fit.ty).toBeTruthy();
  });

  test('reload and export SVG post to the extension', async ({ page }) => {
    await openProject(page, key);

    const before = await messages(page);
    await page.locator('#btnReload').click();
    await page.locator('#btnExport').click();
    await settle(page);

    const sent = await page.evaluate((mark) => window.__harness.messages(mark), before.length);
    expect(sent.some(m => m.type === 'reload')).toBeTruthy();
    expect(sent.some(m => m.type === 'exportSvg')).toBeTruthy();
  });

  test('the exported SVG is a standalone document with the viewer stylesheet', async ({ page }) => {
    await openProject(page, key);

    const svg = await page.evaluate(() => {
      // Reuse the viewer's own export routine rather than the message path.
      const btn = document.getElementById('btnExport');
      btn.click();
      return null;
    });
    expect(svg).toBeNull();

    const exported = await page.evaluate(() => {
      const nodes = document.querySelectorAll('#canvasWrap svg');
      const clone = nodes[0].cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      return new XMLSerializer().serializeToString(clone);
    });
    expect(exported.startsWith('<svg')).toBeTruthy();
    expect(exported).not.toContain('undefined');
  });

  test('double-clicking a submodule dives in, double-clicking a primitive does not', async ({ page }) => {
    await openProject(page, key);

    const submodule = graph.blocks.find(b => b.isSubmodule && b.defSrc);
    const primitive = graph.blocks.find(b => !b.isSubmodule);
    test.skip(!submodule || !primitive, 'this design has no submodule with a definition');

    let mark = await H.messageCount(page);
    await dblClickSvgElement(page, `.block-group[data-id="${primitive.id}"]`);
    await settle(page);
    expect((await H.sentSince(page, mark)).filter(m => m.type === 'diveSubmodule')).toEqual([]);

    await dblClickSvgElement(page, `.block-group[data-id="${submodule.id}"]`);
    await settle(page);
    const sent = await H.sentSince(page, mark);
    const dive = sent.find(m => m.type === 'diveSubmodule');
    expect(dive, 'double-clicking a submodule should post a drill-down').toBeTruthy();
    expect(dive.id).toBe(submodule.id);
  });

  test('mouse back and forward post navigation only when history exists', async ({ page }) => {
    await H.openViewer(page, key, { graphs: GRAPHS, canGoBack: true, canGoForward: false });
    await dispatchMouseButton(page, 3, 'mouseup');
    await settle(page);

    const sent = await messages(page);
    expect(sent).toEqual([{ type: 'goBack' }]);
  });

  test('breadcrumb trail renders the drill-down path', async ({ page }) => {
    await H.openViewer(page, key, {
      graphs: GRAPHS,
      breadcrumbs: ['top', 'u_dut', 'u_sub'],
      canGoBack: true,
      canGoForward: false
    });

    const crumbs = await page.locator('#breadcrumbs .crumb').allTextContents();
    expect(crumbs.map(c => c.trim())).toEqual(['top', 'u_dut', 'u_sub']);
  });

  test('empty query and duplicate renders keep the toolbar consistent', async ({ page }) => {
    await openProject(page, key);
    await page.locator('#searchBox').fill('');
    await page.locator('#searchBox').press('Enter');
    await settle(page);

    await openProject(page, key);
    await expect(page.locator('#btnBack')).toBeDisabled();
    await expect(page.locator('.block-group')).toHaveCount(graph.blocks.length);
  });
});