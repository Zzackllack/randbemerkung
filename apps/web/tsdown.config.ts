import { defineConfig } from 'tsdown'

// Standalone CLI bundle for the production web image. Everything except the
// native better-sqlite3 binding is bundled so the runtime only needs .output.
export default defineConfig({
  entry: ['src/cli/create-admin.ts'],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outDir: 'dist/cli',
  clean: true,
  dts: false,
  deps: {
    neverBundle: ['better-sqlite3'],
    alwaysBundle: [/^@randbemerkung\//],
    onlyBundle: false,
  },
})
