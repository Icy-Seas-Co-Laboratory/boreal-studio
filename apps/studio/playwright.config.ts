import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.e2e.ts',
  timeout: 45000,
  use: { baseURL: 'http://127.0.0.1:4175', viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'npm run build && sirv build --host 127.0.0.1 --port 4175',
    url: 'http://127.0.0.1:4175',
    timeout: 45000
  }
});
