import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  timeout: 15_000,
  workers: 1,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], actionTimeout: 5_000 },
})
