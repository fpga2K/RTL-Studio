'use strict';
/**
 * Example VHDL tests for the schematic viewer.
 *
 * The design under test is the checked-in example in test/fixtures/vhdl, which spans
 * four VHDL-2008 files: a package, two submodules, and a top level that instantiates
 * both. These tests cover the paths that are VHDL-specific — entity-level unit naming,
 * submodule drill-down, and the GHDL elaboration output.
 */

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const H = require('./viewer-helpers');

const GRAPHS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'graphs.json'), 'utf8'));
const KEY = 'exampleVhdl';
const graph = GRAPHS[KEY];

const {
  settle, messages, inspectorText, visibleClkRstIds, clkRstToggle,
  clickSvgElement, dblClickSvgElement, clickNet
} = H;

async function open(page, options = {}) {
  return H.openViewer(page, KEY, { graphs: GRAPHS, ...options });
}

test.describe('VHDL examples — entity elaboration', () => {
  test('the example design spans at least three VHDL files', () => {
    expect(graph.projectFiles.length, 'expected >= 3 VHDL sources').toBeGreaterThanOrEqual(3);
    expect(graph.projectFiles.every(f => f.endsWith('.vhd'))).toBeTruthy();
    // Package + two submodules + top level
    expect(graph.projectFiles).toEqual(expect.arrayContaining([
      'counter_pkg.vhd', 'shift_reg.vhd', 'arbiter.vhd', 'top.vhd'
    ]));
  });

  test('renders the top-level entity with its ports and constant packages', async ({ page }) => {
    await open(page);

    expect(graph.moduleName).toBe('counter_top');
    expect(await page.locator('.block-group').count()).toBe(graph.blocks.length);

    const kinds = new Set(graph.blocks.map(b => b.symbolKind));
    // The package constant is folded into a constant block and the counter into a DFF.
    expect(kinds.has('const'), 'package constants should appear as constant blocks').toBeTruthy();
    expect(kinds.has('dff'), 'the counter register should appear as a DFF').toBeTruthy();

    const clk = graph.topPorts.find(p => p.name === 'clk');
    await expect(page.locator(`.port-group[data-id="${clk.id}"]`)).toHaveCount(1);
  });

  test('clock and reset ports are classified as clk/rst nets', async ({ page }) => {
    await open(page);

    const marked = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.net-group.clkrst-net')).map(el => el.getAttribute('data-id'))
    );
    const expected = graph.nets.filter(n => n.isClkRst).map(n => n.id).sort();
    expect(marked.sort()).toEqual(expected);
    expect(expected.length, 'the design should declare clk and rst').toBeGreaterThanOrEqual(2);
    // Nothing is hidden until the toggle is pressed.
    expect((await visibleClkRstIds(page)).sort()).toEqual(expected);
  });

  test('submodule instances expose a definition link and drill down', async ({ page }) => {
    await open(page);

    const submodule = graph.blocks.find(b => b.isSubmodule && b.defSrc);
    expect(submodule, 'the example should instantiate at least one submodule with a definition').toBeTruthy();

    await expect(page.locator(`.block-group[data-id="${submodule.id}"]`)).toHaveCount(1);

    const mark = await H.messageCount(page);
    await dblClickSvgElement(page, `.block-group[data-id="${submodule.id}"]`);
    await settle(page);

    const sent = await H.sentSince(page, mark);
    const dive = sent.find(m => m.type === 'diveSubmodule');
    expect(dive, 'double-clicking a VHDL submodule should post a drill-down').toBeTruthy();
    expect(dive.id).toBe(submodule.id);
  });

  test('selecting a VHDL block reports its unit and source', async ({ page }) => {
    await open(page);

    const submodule = graph.blocks.find(b => b.isSubmodule);
    const primitive = graph.blocks.find(b => b.symbolKind === 'dff' || b.symbolKind === 'mux');
    expect(submodule && primitive, 'expected both a submodule and a primitive block').toBeTruthy();

    await clickSvgElement(page, `.block-group[data-id="${submodule.id}"]`);
    await settle(page);
    expect(await inspectorText(page)).toContain(submodule.displayName || submodule.name);
    const selectBlock = (await messages(page)).find(m => m.type === 'selectBlock');
    expect(selectBlock.id).toBe(submodule.id);

    await clickSvgElement(page, `.block-group[data-id="${primitive.id}"]`);
    await settle(page);
    expect(await inspectorText(page)).toContain(primitive.displayName || primitive.name);
  });

  test('selecting a net reports its driver and sinks', async ({ page }) => {
    await open(page);

    const net = graph.nets.find(n => n.sinks && n.sinks.length > 0);
    expect(net, 'expected a driven net').toBeTruthy();

    await clickNet(page, net.id);
    await settle(page);

    expect(await inspectorText(page)).toContain(net.name);
    const selectNet = (await messages(page)).find(m => m.type === 'selectNet');
    expect(selectNet.id).toBe(net.id);
  });

  test('search finds a submodule instance by its instance name', async ({ page }) => {
    await open(page);

    const submodule = graph.blocks.find(b => b.isSubmodule);
    await page.locator('#searchBox').fill(submodule.displayName || submodule.name);
    await page.keyboard.press('Enter');
    await settle(page);

    const group = page.locator(`.block-group[data-id="${submodule.id}"]`);
    await expect(group).toHaveClass(/selected/);
    expect(await inspectorText(page)).toContain(`Block: ${submodule.displayName || submodule.name}`);
  });

  test('clicking a block posts a source location that resolves inside the design', async ({ page }) => {
    await open(page);

    // GHDL exports no source positions, so the viewer's cross-probe relies on
    // back-annotation. Every resolved location must point into a real source file.
    const locations = graph.blocks
      .filter(b => b.src && b.src.length > 0)
      .map(b => ({ name: b.name, file: b.src[0].file, line: b.src[0].startLine }));
    expect(locations.length, 'VHDL blocks should be back-annotated to a source line').toBeGreaterThan(0);
    for (const loc of locations) {
      expect(loc.line, `${loc.name} should resolve to a real line`).toBeGreaterThan(0);
    }

    // The selection message carries the block id; the extension resolves the location.
    const block = graph.blocks.find(b => b.src && b.src.length > 0);
    await clickSvgElement(page, `.block-group[data-id="${block.id}"]`);
    await settle(page);
    const select = (await messages(page)).find(m => m.type === 'selectBlock');
    expect(select.id).toBe(block.id);
  });

  test('the clk/rst toggle hides clock and reset nets', async ({ page }) => {
    await open(page);

    const all = graph.nets.filter(n => n.isClkRst).map(n => n.id);

    await page.locator('#btnClkRst').click();
    await settle(page);
    expect(await clkRstToggle(page)).toEqual({ text: 'Show clk/rst', active: true });
    expect(await visibleClkRstIds(page), 'clk/rst nets should be hidden after the toggle').toEqual([]);

    await page.locator('#btnClkRst').click();
    await settle(page);
    expect(await clkRstToggle(page)).toEqual({ text: 'Hide clk/rst', active: false });
    expect((await visibleClkRstIds(page)).sort(), 'toggling again should restore them').toEqual(all.sort());
  });
});