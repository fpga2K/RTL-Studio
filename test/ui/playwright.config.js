const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*.spec.js',
  timeout: 60000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  workers: 4,
  reporter: [['list']],
  use: {
    headless: true,
    viewport: { width: 1400, height: 900 }
  }
});