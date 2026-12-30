import { defineConfig } from 'tsdown'

// Build the local CLI entrypoint as one module. Runtime dependencies stay
// external and resolve from the production node_modules tree copied into the
// runtime image by the web Dockerfile (only better-sqlite3 is native).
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
