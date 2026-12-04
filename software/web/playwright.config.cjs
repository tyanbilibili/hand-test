const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  fullyParallel: false,
  reporter: "line",
  use: {
    baseURL: "http://127.0.0.1:8765/web/",
    channel: "msedge",
    headless: true,
    viewport: { width: 1440, height: 1000 },
  },
  webServer: {
    command: "python -m http.server 8765 --bind 127.0.0.1 --directory ..",
    url: "http://127.0.0.1:8765/web/",
    reuseExistingServer: true,
    timeout: 20_000,
  },
});
