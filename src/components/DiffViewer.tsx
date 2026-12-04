import React, { useMemo, useState } from 'react';
import { Columns2, GitMerge, List, X } from 'lucide-react';
import type { FileDiffPatch, UiLanguage } from '../../acode-plugin/src/types';
import {
  acceptAllHunks,
  applySelectedHunks,
  buildSideBySideRows,
  createFileDiffPatch,
  rejectAllHunks,
} from '../../acode-plugin/src/agent/diffEngine';
import { t } from '../../acode-plugin/src/i18n/translations';

export interface DiffViewerProps {
  patch?: FileDiffPatch;
  filePath?: string;
  currentContent?: string;
  proposedContent?: string;
  language?: UiLanguage;
  onHunkDecision?: (
    patchPath: string,
    hunkId: string,
    decision: 'accepted' | 'rejected',
    nextContent: string
  ) => void;
  onMergeHunk?: (patchPath: string, hunkId: string, nextContent: string) => void;
  onAcceptAll?: (patchPath: string, nextContent: string) => void;
  onRejectAll?: (patchPath: string, nextContent: string) => void;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  patch,
  filePath,
  currentContent,
  proposedContent,
  language = 'en',
  onHunkDecision,
  onMergeHunk,
  onAcceptAll,
  onRejectAll,
}) => {
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split');
  const [localStatuses, setLocalStatuses] = useState<Record<string, 'accepted' | 'rejected' | 'pending'>>({});

  const basePatch = useMemo<FileDiffPatch>(() => {
    if (patch) return patch;
    return createFileDiffPatch(
      filePath ?? 'untitled.ts',
      currentContent ?? '',
      proposedContent ?? ''
    );
  }, [patch, filePath, currentContent, proposedContent]);

  const effectivePatch = useMemo<FileDiffPatch>(() => {
    if (patch) return patch;
    return {
      ...basePatch,
      hunks: basePatch.hunks.map((h) => ({
        ...h,
        status: localStatuses[h.id] ?? h.status,
      })),
    };
  }, [patch, basePatch, localStatuses]);

  const stats = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    let mergedCount = 0;
    for (const hunk of effectivePatch.hunks) {
      if (hunk.status === 'accepted') mergedCount++;
      for (const line of hunk.lines) {
        if (line.type === 'add') additions++;
        else if (line.type === 'remove') deletions++;
      }
    }
    return { additions, deletions, mergedCount };
  }, [effectivePatch]);

  const handleHunkAction = (hunkId: string, decision: 'accepted' | 'rejected') => {
    const nextPatch: FileDiffPatch = {
      ...effectivePatch,
      hunks: effectivePatch.hunks.map((h) => (h.id === hunkId ? { ...h, status: decision } : h)),
    };
    const mergedContent = applySelectedHunks(nextPatch);
    if (!patch) {
      setLocalStatuses((prev) => ({ ...prev, [hunkId]: decision }));
    }
    if (decision === 'accepted') {
      onMergeHunk?.(effectivePatch.path, hunkId, mergedContent);
    }
    onHunkDecision?.(effectivePatch.path, hunkId, decision, mergedContent);
  };

  const handleMergeAll = () => {
    const nextPatch = acceptAllHunks(effectivePatch);
    const mergedContent = applySelectedHunks(nextPatch);
    if (!patch) {
      const nextMap: Record<string, 'accepted'> = {};
      nextPatch.hunks.forEach((h) => {
        nextMap[h.id] = 'accepted';
      });
      setLocalStatuses(nextMap);
    }
    onAcceptAll?.(effectivePatch.path, mergedContent);
  };

  const handleRejectAll = () => {
    const nextPatch = rejectAllHunks(effectivePatch);
    const revertedContent = applySelectedHunks(nextPatch);
    if (!patch) {
      const nextMap: Record<string, 'rejected'> = {};
      nextPatch.hunks.forEach((h) => {
        nextMap[h.id] = 'rejected';
      });
      setLocalStatuses(nextMap);
    }
    onRejectAll?.(effectivePatch.path, revertedContent);
  };

  return (
    <div
      data-testid="diff-viewer"
      className="mt-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
            {effectivePatch.isNewFile ? '+ ' : effectivePatch.isDeleted ? '- ' : '~ '}
            {effectivePatch.path}
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
            · {effectivePatch.hunks.length} {effectivePatch.hunks.length === 1 ? 'hunk' : 'hunks'}
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums whitespace-nowrap">
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
              +{stats.additions}
            </span>
            <span className="text-rose-600 dark:text-rose-400 font-semibold">
              -{stats.deletions}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                viewMode === 'split'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Columns2 className="w-3 h-3" />
              {t(language, 'sideBySideView')}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                viewMode === 'unified'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <List className="w-3 h-3" />
              {t(language, 'unifiedView')}
            </button>
          </div>

          <button
            type="button"
            onClick={handleMergeAll}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
          >
            <GitMerge className="w-3 h-3" />
            {t(language, 'mergeAllHunks')}
          </button>
          <button
            type="button"
            onClick={handleRejectAll}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-rose-500/50 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors whitespace-nowrap"
          >
            <X className="w-3 h-3" />
            {t(language, 'rejectAllHunks')}
          </button>
        </div>
      </div>

      <div className="divide-y divide-slate-200 dark:divide-slate-800">
        {effectivePatch.hunks.length === 0 ? (
          <div className="px-3 py-4 text-xs text-slate-500 dark:text-slate-400">
            No textual differences between current file and proposed changes.
          </div>
        ) : (
          effectivePatch.hunks.map((hunk) => {
            const statusLabel = hunk.status === 'accepted' ? 'merged' : hunk.status;
            return (
              <div key={hunk.id} data-testid={`diff-hunk-${hunk.id}`} className="text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-100/60 dark:bg-slate-900/60">
                  <code className="font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                    {hunk.header}
                  </code>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      data-testid={`hunk-status-${hunk.id}`}
                      className={`text-[11px] font-medium capitalize ${
                        hunk.status === 'accepted'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : hunk.status === 'rejected'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {statusLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleHunkAction(hunk.id, 'accepted')}
                      aria-label={`${t(language, 'mergeHunk')} ${hunk.id}`}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        hunk.status === 'accepted'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-emerald-500/10'
                      }`}
                    >
                      <GitMerge className="w-3 h-3" />
                      {t(language, 'mergeHunk')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleHunkAction(hunk.id, 'rejected')}
                      aria-label={`${t(language, 'rejectHunk')} ${hunk.id}`}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        hunk.status === 'rejected'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-rose-500/10'
                      }`}
                    >
                      <X className="w-3 h-3" />
                      {t(language, 'rejectHunk')}
                    </button>
                  </div>
                </div>

                {viewMode === 'split' ? (
                  <div
                    data-testid="diff-side-by-side"
                    className="overflow-x-auto bg-white dark:bg-[#0B0F17] font-mono text-[11px] leading-relaxed"
                  >
                    <div className="grid grid-cols-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <div className="px-2.5 py-1 border-r border-slate-200 dark:border-slate-800">
                        Original
                      </div>
                      <div className="px-2.5 py-1">AI Proposed</div>
                    </div>
                    {buildSideBySideRows(hunk).map((row, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-2 border-b border-slate-100 dark:border-slate-900/70 last:border-b-0"
                      >
                        <div
                          className={`flex items-start gap-2 px-2 py-0.5 border-r border-slate-200 dark:border-slate-800 whitespace-pre-wrap break-all ${
                            row.leftType === 'remove'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                              : row.leftType === 'empty'
                                ? 'bg-slate-50/60 dark:bg-slate-900/30 text-slate-400 select-none'
                                : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <span className="w-7 shrink-0 text-right opacity-50 tabular-nums select-none">
                            {row.leftLineNumber ?? ''}
                          </span>
                          <span className="w-3 shrink-0 opacity-70 select-none">
                            {row.leftType === 'remove' ? '-' : ' '}
                          </span>
                          <span className="flex-1 min-w-0">
                            {row.leftType === 'empty' ? ' ' : row.leftContent}
                          </span>
                        </div>

                        <div
                          className={`flex items-start gap-2 px-2 py-0.5 whitespace-pre-wrap break-all ${
                            row.rightType === 'add'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : row.rightType === 'empty'
                                ? 'bg-slate-50/60 dark:bg-slate-900/30 text-slate-400 select-none'
                                : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          <span className="w-7 shrink-0 text-right opacity-50 tabular-nums select-none">
                            {row.rightLineNumber ?? ''}
                          </span>
                          <span className="w-3 shrink-0 opacity-70 select-none">
                            {row.rightType === 'add' ? '+' : ' '}
                          </span>
                          <span className="flex-1 min-w-0">
                            {row.rightType === 'empty' ? ' ' : row.rightContent}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="p-2.5 font-mono text-[11.5px] leading-relaxed overflow-x-auto bg-white dark:bg-[#0B0F17]">
                    {hunk.lines.map((line, idx) => (
                      <div
                        key={idx}
                        className={
                          line.type === 'add'
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-1.5 -mx-1.5'
                            : line.type === 'remove'
                              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 px-1.5 -mx-1.5'
                              : 'text-slate-600 dark:text-slate-400'
                        }
                      >
                        <span className="inline-block w-4 select-none opacity-60">
                          {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                        </span>
                        {line.content}
                      </div>
                    ))}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
