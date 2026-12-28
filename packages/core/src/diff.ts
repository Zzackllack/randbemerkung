import type { ReviewFinding } from './review'

export interface DiffFileLike {
  filename: string
  previousFilename?: string
  status: string
  patch?: string | null
}

export interface PatchLineSets {
  left: Set<number>
  right: Set<number>
}

export interface AnchoredFinding {
  finding: ReviewFinding
  anchored: true
  lineText: string
  previousFilename?: string
}

export interface UnanchoredFinding {
  finding: ReviewFinding
  anchored: false
  reason: string
}

export type AnchorResult = AnchoredFinding | UnanchoredFinding

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Extracts the old (LEFT) and new (RIGHT) line numbers covered by a unified
 * diff patch from the GitHub files API. Context lines are valid on both sides.
 */
export function collectPatchLines(
  patch: string | null | undefined,
): PatchLineSets {
  const { left, right } = indexPatch(patch)
  return { left: new Set(left.keys()), right: new Set(right.keys()) }
}

interface PatchLine {
  hunk: number
  text: string
}

function indexPatch(patch: string | null | undefined) {
  const left = new Map<number, PatchLine>()
  const right = new Map<number, PatchLine>()
  if (!patch) return { left, right }

  let oldLine = 0
  let newLine = 0
  let hunk = 0
  let inHunk = false

  for (const rawLine of patch.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine

    if (line.startsWith('@@')) {
      const match = HUNK_HEADER.exec(line)
      if (!match) {
        inHunk = false
        continue
      }
      oldLine = Number(match[1] ?? 0)
      newLine = Number(match[3] ?? 0)
      hunk += 1
      inHunk = true
      continue
    }

    if (!inHunk) continue
    if (line.startsWith('\\')) continue
    if (line === '') continue

    const entry = { hunk, text: line.slice(1) }
    const marker = line[0]
    if (marker === '+') {
      right.set(newLine, entry)
      newLine += 1
    } else if (marker === '-') {
      left.set(oldLine, entry)
      oldLine += 1
    } else if (marker === ' ') {
      left.set(oldLine, entry)
      right.set(newLine, entry)
      oldLine += 1
      newLine += 1
    }
  }

  return { left, right }
}

/**
 * Keeps only findings that can be posted as GitHub inline comments. Anything
 * that cannot be anchored is returned separately so the caller can fold it
 * into the review body instead of silently dropping it.
 */
export function anchorFindings(
  files: DiffFileLike[],
  findings: ReviewFinding[],
): AnchorResult[] {
  const filesByPath = new Map(files.map((file) => [file.filename, file]))
  const lineCache = new Map<string, ReturnType<typeof indexPatch>>()

  return findings.map((finding): AnchorResult => {
    const file = filesByPath.get(finding.path)
    if (!file) {
      return { finding, anchored: false, reason: 'file_not_in_diff' }
    }
    if (file.status === 'removed') {
      return { finding, anchored: false, reason: 'file_removed' }
    }
    if (!file.patch) {
      return { finding, anchored: false, reason: 'no_text_patch' }
    }

    let lines = lineCache.get(file.filename)
    if (!lines) {
      lines = indexPatch(file.patch)
      lineCache.set(file.filename, lines)
    }

    const validLines = finding.side === 'LEFT' ? lines.left : lines.right
    const anchor = validLines.get(finding.line)
    if (!anchor) {
      return { finding, anchored: false, reason: 'line_not_in_diff' }
    }

    let startLine = finding.startLine
    if (startLine !== undefined) {
      if (startLine > finding.line) {
        return { finding, anchored: false, reason: 'start_line_after_line' }
      }
      if (startLine === finding.line) {
        startLine = undefined
      } else if (!validLines.has(startLine)) {
        return { finding, anchored: false, reason: 'start_line_not_in_diff' }
      } else if (validLines.get(startLine)?.hunk !== anchor.hunk) {
        return { finding, anchored: false, reason: 'range_crosses_hunks' }
      }
    }

    const normalized: ReviewFinding = {
      ...finding,
      ...(startLine !== undefined ? { startLine } : {}),
    }
    if (startLine === undefined) delete normalized.startLine

    return {
      finding: normalized,
      anchored: true,
      lineText: anchor.text,
      previousFilename: file.previousFilename,
    }
  })
}

export function formatFindingBody(finding: ReviewFinding): string {
  const heading = finding.title ? `**${finding.title}** — ` : ''
  const severity = finding.severity.toUpperCase()
  return `**${severity}** · ${heading}${finding.body}`
}

export function buildUnanchoredSection(
  unanchored: Array<{ finding: ReviewFinding; reason: string }>,
): string {
  if (unanchored.length === 0) return ''
  const entries = unanchored.map(({ finding, reason }) => {
    const location = `${finding.path}:${finding.line}`
    return `- \`${location}\` (${finding.severity}, ${reason}): ${formatFindingBody(finding)}`
  })
  return `\n\n### Findings outside the diff\n\n${entries.join('\n')}`
}
