import assert from 'node:assert/strict'
import { it } from 'node:test'
import { isDocumentationOnly } from './documentation'

const readme = { filename: 'README.md', status: 'modified' }
const guide = { filename: 'docs/setup/install.md', status: 'added' }

it('recognizes conventional root documents and Markdown under docs/', () => {
  const files = [
    readme,
    guide,
    { filename: 'Security.MD', status: 'removed' },
    {
      filename: 'docs/new.md',
      previousFilename: 'docs/old.md',
      status: 'renamed',
    },
  ]
  assert.equal(isDocumentationOnly(files, files.length), true)
})

it('requires a complete inventory without duplicate paths or ambiguous changes', () => {
  assert.equal(isDocumentationOnly([], 0), false)
  assert.equal(isDocumentationOnly([readme], 2), false)
  assert.equal(isDocumentationOnly([guide, guide], 2), false)
  for (const status of ['renamed', 'copied', 'unknown']) {
    assert.equal(isDocumentationOnly([{ ...guide, status }], 1), false)
  }
  for (const filename of [
    'src/app.ts',
    'docs/build.js',
    'docs/theme.mdx',
    'docs/guide.md.ts',
    'AGENTS.md',
    '.github/workflows/test.md',
    'prompts/review.md',
    'docs/../prompt.md',
    'docs//file.md',
    'docs/.hidden/a.md',
    'docs/a\\b.md',
  ]) {
    const file = { filename, status: 'modified' }
    assert.equal(isDocumentationOnly([readme, file], 2), false, filename)
    assert.equal(
      isDocumentationOnly(
        [{ ...guide, status: 'renamed', previousFilename: filename }],
        1,
      ),
      false,
      filename,
    )
    assert.equal(
      isDocumentationOnly(
        [{ ...file, status: 'renamed', previousFilename: guide.filename }],
        1,
      ),
      false,
      filename,
    )
  }
})
