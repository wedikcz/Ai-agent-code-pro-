import type { FileDiffPatch, FileSystemAdapter, UiLanguage } from '../types';
import {
  acceptAllHunks,
  applySelectedHunks,
  buildSideBySideRows,
  createFileDiffPatch,
  rejectAllHunks,
} from '../agent/diffEngine';
import { t } from '../i18n/translations';

export interface DiffStats {
  additions: number;
  deletions: number;
  mergedHunks: number;
  rejectedHunks: number;
  pendingHunks: number;
}

export interface DiffViewerOptions {
  patch?: FileDiffPatch;
  filePath?: string;
  currentContent?: string;
  proposedContent?: string;
  language: UiLanguage;
  fs?: FileSystemAdapter;
  onApplied?: (path: string, content: string, updatedPatch: FileDiffPatch) => void;
  onPatchChange?: (updatedPatch: FileDiffPatch) => void;
}

export class DiffViewer {
  static createPatchFromContents(
    filePath: string,
    currentContent: string,
    proposedContent: string,
    options: { isNewFile?: boolean; isDeleted?: boolean; contextLines?: number } = {}
  ): FileDiffPatch {
    return createFileDiffPatch(filePath, currentContent, proposedContent, options);
  }

  static summarizePatchStats(patch: FileDiffPatch): DiffStats {
    let additions = 0;
    let deletions = 0;
    let mergedHunks = 0;
    let rejectedHunks = 0;
    let pendingHunks = 0;

    for (const hunk of patch.hunks) {
      if (hunk.status === 'accepted') mergedHunks++;
      else if (hunk.status === 'rejected') rejectedHunks++;
      else pendingHunks++;

      for (const line of hunk.lines) {
        if (line.type === 'add') additions++;
        else if (line.type === 'remove') deletions++;
      }
    }

    return { additions, deletions, mergedHunks, rejectedHunks, pendingHunks };
  }

  static mergeHunk(
    patch: FileDiffPatch,
    hunkId: string
  ): { patch: FileDiffPatch; content: string } {
    const nextPatch: FileDiffPatch = {
      ...patch,
      hunks: patch.hunks.map((h) => (h.id === hunkId ? { ...h, status: 'accepted' as const } : h)),
    };
    return {
      patch: nextPatch,
      content: applySelectedHunks(nextPatch),
    };
  }

  static rejectHunk(
    patch: FileDiffPatch,
    hunkId: string
  ): { patch: FileDiffPatch; content: string } {
    const nextPatch: FileDiffPatch = {
      ...patch,
      hunks: patch.hunks.map((h) => (h.id === hunkId ? { ...h, status: 'rejected' as const } : h)),
    };
    return {
      patch: nextPatch,
      content: applySelectedHunks(nextPatch),
    };
  }

  static render(options: DiffViewerOptions): HTMLElement {
    const lang = options.language;
    const initialPatch =
      options.patch ??
      DiffViewer.createPatchFromContents(
        options.filePath ?? 'untitled.ts',
        options.currentContent ?? '',
        options.proposedContent ?? ''
      );

    const container = document.createElement('div');
    container.className = 'ai-diff-card';
    container.setAttribute('data-component', 'diff-viewer');

    let viewMode: 'split' | 'unified' = 'split';
    let currentPatch = initialPatch;

    const header = document.createElement('div');
    header.className = 'ai-diff-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ai-row';

    const title = document.createElement('span');
    title.className = 'ai-diff-path';
    title.textContent = `${currentPatch.isNewFile ? '+ ' : currentPatch.isDeleted ? '- ' : '~ '}${currentPatch.path}`;

    const statsWrap = document.createElement('span');
    statsWrap.className = 'ai-diff-stats';

    const addBadge = document.createElement('span');
    addBadge.className = 'ai-diff-stat-add';
    const delBadge = document.createElement('span');
    delBadge.className = 'ai-diff-stat-del';
    statsWrap.append(addBadge, delBadge);
    titleWrap.append(title, statsWrap);

    const updateHeaderStats = () => {
      const stats = DiffViewer.summarizePatchStats(currentPatch);
      addBadge.textContent = `+${stats.additions}`;
      delBadge.textContent = `-${stats.deletions}`;
    };
    updateHeaderStats();

    const headerActions = document.createElement('div');
    headerActions.className = 'ai-row';

    const toggleViewBtn = document.createElement('button');
    toggleViewBtn.type = 'button';
    toggleViewBtn.className = 'ai-btn-tiny';
    const syncToggleLabel = () => {
      toggleViewBtn.textContent =
        viewMode === 'split' ? t(lang, 'unifiedView') : t(lang, 'sideBySideView');
    };
    syncToggleLabel();
    toggleViewBtn.onclick = () => {
      viewMode = viewMode === 'split' ? 'unified' : 'split';
      syncToggleLabel();
      renderHunks();
    };

    const applyAndPersist = async (nextPatch: FileDiffPatch) => {
      currentPatch = nextPatch;
      if (options.patch) {
        options.patch.hunks.forEach((h, idx) => {
          if (nextPatch.hunks[idx]) {
            h.status = nextPatch.hunks[idx].status;
          }
        });
      }
      const nextContent = applySelectedHunks(currentPatch);
      if (options.fs) {
        await options.fs.writeFile(currentPatch.path, nextContent);
      }
      updateHeaderStats();
      options.onPatchChange?.(currentPatch);
      options.onApplied?.(currentPatch.path, nextContent, currentPatch);
      renderHunks();
    };

    const mergeAllBtn = document.createElement('button');
    mergeAllBtn.type = 'button';
    mergeAllBtn.className = 'ai-btn-tiny accept';
    mergeAllBtn.textContent = t(lang, 'mergeAllHunks');
    mergeAllBtn.onclick = () => {
      void applyAndPersist(acceptAllHunks(currentPatch));
    };

    const rejectAllBtn = document.createElement('button');
    rejectAllBtn.type = 'button';
    rejectAllBtn.className = 'ai-btn-tiny danger';
    rejectAllBtn.textContent = t(lang, 'rejectAllHunks');
    rejectAllBtn.onclick = () => {
      void applyAndPersist(rejectAllHunks(currentPatch));
    };

    headerActions.append(toggleViewBtn, mergeAllBtn, rejectAllBtn);
    header.append(titleWrap, headerActions);
    container.appendChild(header);

    const hunksWrap = document.createElement('div');
    hunksWrap.className = 'ai-diff-hunks';
    container.appendChild(hunksWrap);

    const renderHunks = () => {
      hunksWrap.textContent = '';

      if (currentPatch.hunks.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'ai-muted';
        emptyEl.style.padding = '8px 10px';
        emptyEl.textContent = 'No textual differences detected.';
        hunksWrap.appendChild(emptyEl);
        return;
      }

      currentPatch.hunks.forEach((hunk) => {
        const hunkEl = document.createElement('div');
        hunkEl.className = `ai-diff-hunk status-${hunk.status}`;

        const hunkBar = document.createElement('div');
        hunkBar.className = 'ai-hunk-bar';

        const hunkMeta = document.createElement('div');
        hunkMeta.className = 'ai-row';
        const hunkLabel = document.createElement('code');
        hunkLabel.textContent = hunk.header;
        const hunkStatus = document.createElement('span');
        const statusLabel = hunk.status === 'accepted' ? 'merged' : hunk.status;
        hunkStatus.className = `ai-hunk-badge ${statusLabel}`;
        hunkStatus.textContent = statusLabel;
        hunkMeta.append(hunkLabel, hunkStatus);

        const actions = document.createElement('div');
        actions.className = 'ai-hunk-actions';

        const mergeBtn = document.createElement('button');
        mergeBtn.type = 'button';
        mergeBtn.className = 'ai-btn-tiny accept';
        mergeBtn.setAttribute('data-action', 'merge-hunk');
        mergeBtn.textContent = t(lang, 'mergeHunk');
        mergeBtn.onclick = () => {
          const { patch: nextPatch } = DiffViewer.mergeHunk(currentPatch, hunk.id);
          void applyAndPersist(nextPatch);
        };

        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'ai-btn-tiny reject';
        rejectBtn.setAttribute('data-action', 'reject-hunk');
        rejectBtn.textContent = t(lang, 'rejectHunk');
        rejectBtn.onclick = () => {
          const { patch: nextPatch } = DiffViewer.rejectHunk(currentPatch, hunk.id);
          void applyAndPersist(nextPatch);
        };

        actions.append(mergeBtn, rejectBtn);
        hunkBar.append(hunkMeta, actions);
        hunkEl.appendChild(hunkBar);

        if (viewMode === 'split') {
          const splitGrid = document.createElement('div');
          splitGrid.className = 'ai-diff-split';

          const colHeads = document.createElement('div');
          colHeads.className = 'ai-diff-split-head';
          const origHead = document.createElement('span');
          origHead.textContent = 'Original';
          const propHead = document.createElement('span');
          propHead.textContent = 'AI Proposed';
          colHeads.append(origHead, propHead);
          splitGrid.appendChild(colHeads);

          const rows = buildSideBySideRows(hunk);
          rows.forEach((row) => {
            const rowEl = document.createElement('div');
            rowEl.className = 'ai-diff-split-row';

            const leftCell = document.createElement('div');
            leftCell.className = `ai-diff-cell ${row.leftType}`;
            const leftNum = document.createElement('span');
            leftNum.className = 'ai-diff-lnum';
            leftNum.textContent = row.leftLineNumber !== undefined ? String(row.leftLineNumber) : '';
            const leftMarker = document.createElement('span');
            leftMarker.className = 'ai-diff-marker';
            leftMarker.textContent = row.leftType === 'remove' ? '-' : ' ';
            const leftCode = document.createElement('span');
            leftCode.className = 'ai-diff-code';
            leftCode.textContent = row.leftContent;
            leftCell.append(leftNum, leftMarker, leftCode);

            const rightCell = document.createElement('div');
            rightCell.className = `ai-diff-cell ${row.rightType}`;
            const rightNum = document.createElement('span');
            rightNum.className = 'ai-diff-lnum';
            rightNum.textContent = row.rightLineNumber !== undefined ? String(row.rightLineNumber) : '';
            const rightMarker = document.createElement('span');
            rightMarker.className = 'ai-diff-marker';
            rightMarker.textContent = row.rightType === 'add' ? '+' : ' ';
            const rightCode = document.createElement('span');
            rightCode.className = 'ai-diff-code';
            rightCode.textContent = row.rightContent;
            rightCell.append(rightNum, rightMarker, rightCode);

            rowEl.append(leftCell, rightCell);
            splitGrid.appendChild(rowEl);
          });

          hunkEl.appendChild(splitGrid);
        } else {
          const pre = document.createElement('pre');
          pre.className = 'ai-diff-lines';
          hunk.lines.forEach((line) => {
            const lineEl = document.createElement('div');
            lineEl.className = `ai-diff-line ${line.type}`;
            const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
            lineEl.textContent = `${prefix}${line.content}`;
            pre.appendChild(lineEl);
          });
          hunkEl.appendChild(pre);
        }

        hunksWrap.appendChild(hunkEl);
      });
    };

    renderHunks();
    return container;
  }
}
