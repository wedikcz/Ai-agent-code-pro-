import type { DiffHunk, DiffLine, FileDiffPatch } from '../types';

interface RawEditOp {
  type: 'equal' | 'remove' | 'add';
  line: string;
  oldIdx: number;
  newIdx: number;
}

function computeLineOperations(beforeLines: string[], afterLines: string[]): RawEditOp[] {
  const m = beforeLines.length;
  const n = afterLines.length;

  // LCS matrix for clean hunk generation (fall back to simple prefix/suffix for huge files > 2000 lines)
  if (m * n > 400000) {
    let prefix = 0;
    while (prefix < m && prefix < n && beforeLines[prefix] === afterLines[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < m - prefix &&
      suffix < n - prefix &&
      beforeLines[m - 1 - suffix] === afterLines[n - 1 - suffix]
    ) {
      suffix++;
    }
    const ops: RawEditOp[] = [];
    for (let i = 0; i < prefix; i++) {
      ops.push({ type: 'equal', line: beforeLines[i], oldIdx: i + 1, newIdx: i + 1 });
    }
    for (let i = prefix; i < m - suffix; i++) {
      ops.push({ type: 'remove', line: beforeLines[i], oldIdx: i + 1, newIdx: prefix + 1 });
    }
    for (let j = prefix; j < n - suffix; j++) {
      ops.push({ type: 'add', line: afterLines[j], oldIdx: m - suffix + 1, newIdx: j + 1 });
    }
    for (let k = 0; k < suffix; k++) {
      ops.push({
        type: 'equal',
        line: beforeLines[m - suffix + k],
        oldIdx: m - suffix + k + 1,
        newIdx: n - suffix + k + 1,
      });
    }
    return ops;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const ops: RawEditOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({ type: 'equal', line: beforeLines[i], oldIdx: i + 1, newIdx: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'remove', line: beforeLines[i], oldIdx: i + 1, newIdx: j + 1 });
      i++;
    } else {
      ops.push({ type: 'add', line: afterLines[j], oldIdx: i + 1, newIdx: j + 1 });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: 'remove', line: beforeLines[i], oldIdx: i + 1, newIdx: j + 1 });
    i++;
  }
  while (j < n) {
    ops.push({ type: 'add', line: afterLines[j], oldIdx: i + 1, newIdx: j + 1 });
    j++;
  }
  return ops;
}

export function createFileDiffPatch(
  path: string,
  beforeContent: string,
  afterContent: string,
  options: { isNewFile?: boolean; isDeleted?: boolean; contextLines?: number } = {}
): FileDiffPatch {
  const contextCount = options.contextLines ?? 3;
  const beforeLines = beforeContent === '' ? [] : beforeContent.split('\n');
  const afterLines = afterContent === '' ? [] : afterContent.split('\n');
  const ops = computeLineOperations(beforeLines, afterLines);

  const changeIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type !== 'equal') changeIndices.push(idx);
  });

  const hunks: DiffHunk[] = [];
  if (changeIndices.length > 0) {
    let groupStart = Math.max(0, changeIndices[0] - contextCount);
    let groupEnd = Math.min(ops.length - 1, changeIndices[0] + contextCount);

    const groups: Array<[number, number]> = [];
    for (let k = 1; k < changeIndices.length; k++) {
      const idx = changeIndices[k];
      if (idx - contextCount <= groupEnd + 1) {
        groupEnd = Math.min(ops.length - 1, idx + contextCount);
      } else {
        groups.push([groupStart, groupEnd]);
        groupStart = Math.max(0, idx - contextCount);
        groupEnd = Math.min(ops.length - 1, idx + contextCount);
      }
    }
    groups.push([groupStart, groupEnd]);

    groups.forEach(([start, end], hIdx) => {
      const slice = ops.slice(start, end + 1);
      const oldStart = slice[0]?.oldIdx ?? 1;
      const newStart = slice[0]?.newIdx ?? 1;
      let oldLines = 0;
      let newLines = 0;

      const diffLines: DiffLine[] = slice.map((op) => {
        if (op.type === 'equal') {
          oldLines++;
          newLines++;
          return {
            type: 'context',
            content: op.line,
            oldLineNumber: op.oldIdx,
            newLineNumber: op.newIdx,
          };
        }
        if (op.type === 'remove') {
          oldLines++;
          return {
            type: 'remove',
            content: op.line,
            oldLineNumber: op.oldIdx,
          };
        }
        newLines++;
        return {
          type: 'add',
          content: op.line,
          newLineNumber: op.newIdx,
        };
      });

      const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`;
      hunks.push({
        id: `hunk-${hIdx + 1}-${oldStart}-${newStart}`,
        oldStart,
        oldLines,
        newStart,
        newLines,
        header,
        lines: diffLines,
        status: 'pending',
      });
    });
  }

  return {
    path,
    beforeContent,
    afterContent,
    isNewFile: Boolean(options.isNewFile),
    isDeleted: Boolean(options.isDeleted),
    hunks,
  };
}

export function applySelectedHunks(patch: FileDiffPatch): string {
  if (patch.hunks.length === 0) {
    return patch.afterContent;
  }

  const allAccepted = patch.hunks.every((h) => h.status === 'accepted');
  if (allAccepted) return patch.afterContent;

  const allRejected = patch.hunks.every((h) => h.status === 'rejected');
  if (allRejected) return patch.beforeContent;

  // Reconstruct from original lines by applying only accepted hunks
  const originalLines = patch.beforeContent === '' ? [] : patch.beforeContent.split('\n');
  const result: string[] = [];
  let cursor = 1; // 1-indexed line position in originalLines

  const sortedHunks = [...patch.hunks].sort((a, b) => a.oldStart - b.oldStart);

  for (const hunk of sortedHunks) {
    const hunkOldLines = hunk.lines.filter((l) => l.type !== 'add');
    const firstOldLine = hunkOldLines[0]?.oldLineNumber ?? hunk.oldStart;

    while (cursor < firstOldLine && cursor <= originalLines.length) {
      result.push(originalLines[cursor - 1]);
      cursor++;
    }

    if (hunk.status === 'accepted') {
      for (const line of hunk.lines) {
        if (line.type === 'context' || line.type === 'add') {
          result.push(line.content);
        }
        if (line.type === 'context' || line.type === 'remove') {
          cursor++;
        }
      }
    } else {
      // Rejected or still pending: keep original lines
      for (const line of hunk.lines) {
        if (line.type === 'context' || line.type === 'remove') {
          result.push(line.content);
          cursor++;
        }
      }
    }
  }

  while (cursor <= originalLines.length) {
    result.push(originalLines[cursor - 1]);
    cursor++;
  }

  return result.join('\n');
}

export function formatUnifiedDiff(patch: FileDiffPatch): string {
  const header = [`--- a/${patch.path}`, `+++ b/${patch.path}`];
  const body = patch.hunks.map((h) => {
    const lines = h.lines.map((l) => {
      if (l.type === 'add') return `+${l.content}`;
      if (l.type === 'remove') return `-${l.content}`;
      return ` ${l.content}`;
    });
    return [h.header, ...lines].join('\n');
  });
  return [...header, ...body].join('\n');
}

export interface SideBySideRow {
  leftLineNumber?: number;
  leftContent: string;
  leftType: 'context' | 'remove' | 'empty';
  rightLineNumber?: number;
  rightContent: string;
  rightType: 'context' | 'add' | 'empty';
}

/**
 * Aligns hunk removals and additions into side-by-side comparison rows so paired edits
 * appear horizontally opposite each other with empty padding when hunk sizes differ.
 */
export function buildSideBySideRows(hunk: DiffHunk): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  const lines = hunk.lines;
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === 'context') {
      rows.push({
        leftLineNumber: cur.oldLineNumber,
        leftContent: cur.content,
        leftType: 'context',
        rightLineNumber: cur.newLineNumber,
        rightContent: cur.content,
        rightType: 'context',
      });
      i++;
      continue;
    }

    const removedBatch: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'remove') {
      removedBatch.push(lines[i]);
      i++;
    }

    const addedBatch: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'add') {
      addedBatch.push(lines[i]);
      i++;
    }

    const pairCount = Math.max(removedBatch.length, addedBatch.length);
    for (let k = 0; k < pairCount; k++) {
      const rem = removedBatch[k];
      const add = addedBatch[k];
      rows.push({
        leftLineNumber: rem?.oldLineNumber,
        leftContent: rem ? rem.content : '',
        leftType: rem ? 'remove' : 'empty',
        rightLineNumber: add?.newLineNumber,
        rightContent: add ? add.content : '',
        rightType: add ? 'add' : 'empty',
      });
    }
  }

  return rows;
}

export function acceptAllHunks(patch: FileDiffPatch): FileDiffPatch {
  return {
    ...patch,
    hunks: patch.hunks.map((h) => ({ ...h, status: 'accepted' as const })),
  };
}

export function rejectAllHunks(patch: FileDiffPatch): FileDiffPatch {
  return {
    ...patch,
    hunks: patch.hunks.map((h) => ({ ...h, status: 'rejected' as const })),
  };
}

