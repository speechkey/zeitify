import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Same JSX runtime as the app build (@vitejs/plugin-react), for component tests.
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['test/**/*.test.{js,jsx}'],
    // Calendar math works in local time; pin a zone with DST to make tests deterministic.
    env: { TZ: 'Europe/Berlin' },
  },
})
