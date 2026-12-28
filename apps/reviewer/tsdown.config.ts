import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  dts: false,
  deps: {
    neverBundle: ['better-sqlite3'],
    alwaysBundle: [/^@randbemerkung\//],
    // This app bundle intentionally bundles its runtime deps except the
    // native sqlite binding.
    onlyBundle: false,
  },
})
