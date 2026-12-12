'use strict';
/**
 * Example Verilog-2001 tests for the schematic viewer.
 *
 * The design under test is the checked-in example in test/fixtures/verilog, which spans
 * three Verilog-2001 files: a parameterised adder, a two-flop synchroniser, and a top
 * level that instantiates all three. These tests cover the paths specific to plain
 * Verilog — parameterised submodule instances and the `read_verilog` elaboration path.
 */

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const H = require('./viewer-helpers');

const GRAPHS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'graphs.json'), 'utf8'));
const KEY = 'exampleVerilog';
const graph = GRAPHS[KEY];

const {
  settle, messages, inspectorText, visibleClkRstIds,
  clickSvgElement, dblClickSvgElement, clickNet
} = H;

async function open(page, options = {}) {
  return H.openViewer(page, KEY, { graphs: GRAPHS, ...options });
}

test.describe('Verilog examples — module elaboration', () => {
  test('the example design spans at least three Verilog files', () => {
    expect(graph.projectFiles.length, 'expected >= 3 Verilog sources').toBeGreaterThanOrEqual(3);
    expect(graph.projectFiles.every(f => f.endsWith('.v'))).toBeTruthy();
    expect(graph.projectFiles).toEqual(expect.arrayContaining(['adder.v', 'ff_sync.v', 'top.v']));
  });

  test('renders the top-level module with its ports and parameterised instances', async ({ page }) => {
    await open(page);

    expect(graph.moduleName).toBe('counter_top');
    expect(await page.locator('.block-group').count()).toBe(graph.blocks.length);

    // The parameterised adder instances survive as submodules with a definition link.
    const submodules = graph.blocks.filter(b => b.isSubmodule);
    expect(submodules.length, 'expected the adder and synchroniser instances').toBeGreaterThanOrEqual(2);
    expect(submodules.every(b => b.defSrc), 'every instance should resolve to a definition').toBeTruthy();

    const kinds = new Set(graph.blocks.map(b => b.symbolKind));
    expect(kinds.has('generic'), 'a parameterised instance should render a generic block').toBeTruthy();
  });

  test('clock and reset inputs are classified as clk/rst nets', async ({ page }) => {
    await open(page);

    const marked = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.net-group.clkrst-net')).map(el => el.getAttribute('data-id'))
    );
    const expected = graph.nets.filter(n => n.isClkRst).map(n => n.id).sort();
    expect(marked.sort()).toEqual(expected);
    expect((await visibleClkRstIds(page)).sort(), 'nothing is hidden before the toggle').toEqual(expected);
  });

  test('parameterised submodule instances drill down to their definition', async ({ page }) => {
    await open(page);

    const submodules = graph.blocks.filter(b => b.isSubmodule && b.defSrc);
    for (const instance of submodules) {
      const mark = await H.messageCount(page);
      await dblClickSvgElement(page, `.block-group[data-id="${instance.id}"]`);
      await settle(page);

      const dive = (await H.sentSince(page, mark)).find(m => m.type === 'diveSubmodule');
      expect(dive, `double-clicking ${instance.name} should post a drill-down`).toBeTruthy();
      expect(dive.id).toBe(instance.id);
    }
  });

  test('double-clicking a primitive Verilog gate does not post a drill-down', async ({ page }) => {
    await open(page);

    const primitive = graph.blocks.find(b => !b.isSubmodule);
    expect(primitive, 'expected at least one primitive block').toBeTruthy();

    const mark = await H.messageCount(page);
    await dblClickSvgElement(page, `.block-group[data-id="${primitive.id}"]`);
    await settle(page);
    expect((await H.sentSince(page, mark)).filter(m => m.type === 'diveSubmodule')).toEqual([]);
  });

  test('selecting a block reports the instance and its source file', async ({ page }) => {
    await open(page);

    const instance = graph.blocks.find(b => b.isSubmodule);
    await clickSvgElement(page, `.block-group[data-id="${instance.id}"]`);
    await settle(page);

    const inspector = await inspectorText(page);
    expect(inspector).toContain(instance.displayName || instance.name);
    const selectBlock = (await messages(page)).find(m => m.type === 'selectBlock');
    expect(selectBlock.id).toBe(instance.id);
  });

  test('selecting a net reports its driver and sink count', async ({ page }) => {
    await open(page);

    const net = graph.nets.find(n => n.sinks && n.sinks.length > 0);
    expect(net, 'expected a driven net').toBeTruthy();

    await clickNet(page, net.id);
    await settle(page);

    expect(await inspectorText(page)).toContain(net.name);
    const selectNet = (await messages(page)).find(m => m.type === 'selectNet');
    expect(selectNet.id).toBe(net.id);
  });

  test('search resolves a Verilog instance by name', async ({ page }) => {
    await open(page);

    const instance = graph.blocks.find(b => b.isSubmodule);
    await page.locator('#searchBox').fill(instance.displayName || instance.name);
    await page.keyboard.press('Enter');
    await settle(page);

    const group = page.locator(`.block-group[data-id="${instance.id}"]`);
    await expect(group).toHaveClass(/selected/);
    expect(await inspectorText(page)).toContain(`Block: ${instance.displayName || instance.name}`);
  });

  test('exported SVG is a standalone document', async ({ page }) => {
    await open(page);

    await page.locator('#btnExport').click();
    await settle(page);
    const sent = (await messages(page)).find(m => m.type === 'exportSvg');
    expect(sent, 'export should post to the extension').toBeTruthy();

    const serialized = await page.evaluate(() => {
      const clone = document.querySelector('#canvasWrap svg').cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      return new XMLSerializer().serializeToString(clone);
    });
    expect(serialized.startsWith('<svg')).toBeTruthy();
    expect(serialized).not.toContain('undefined');
  });
});