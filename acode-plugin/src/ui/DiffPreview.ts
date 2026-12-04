import type { FileDiffPatch, FileSystemAdapter, UiLanguage } from '../types';
import { DiffViewer } from './DiffViewer';

export class DiffPreviewRenderer {
  static renderPatchElement(
    patch: FileDiffPatch,
    lang: UiLanguage,
    fs: FileSystemAdapter,
    onApplied?: (path: string, content: string) => void
  ): HTMLElement {
    return DiffViewer.render({
      patch,
      language: lang,
      fs,
      onApplied: (path, content) => onApplied?.(path, content),
    });
  }
}
