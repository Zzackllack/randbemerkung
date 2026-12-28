import { defineConfig } from 'tsdown'

// Ship a single executable module to the existing agent-container image.
export default defineConfig({
  entry: ['src/index.ts'],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  clean: true,
  dts: false,
  deps: {
    alwaysBundle: [/.*/],
    onlyBundle: ['hono', '@hono/node-server', 'zod'],
  },
})
