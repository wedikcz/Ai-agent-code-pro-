import type { Checkpoint, FileSnapshot, FileSystemAdapter } from '../types';

export class CheckpointManager {
  private checkpoints: Checkpoint[] = [];

  constructor(initial: Checkpoint[] = []) {
    this.checkpoints = [...initial];
  }

  getCheckpoints(): Checkpoint[] {
    return [...this.checkpoints];
  }

  async createCheckpoint(
    fs: FileSystemAdapter,
    turnId: string,
    messageId: string,
    label: string,
    affectedPaths: string[],
    preCapturedSnapshots?: Map<string, FileSnapshot>
  ): Promise<Checkpoint> {
    const uniquePaths = Array.from(new Set(affectedPaths));
    const files: FileSnapshot[] = [];

    for (const relPath of uniquePaths) {
      const pre = preCapturedSnapshots?.get(relPath);
      if (pre) {
        files.push(pre);
        continue;
      }
      const existed = await fs.exists(relPath);
      const content = existed ? await fs.readFile(relPath) : '';
      files.push({ path: relPath, existed, content });
    }

    const checkpoint: Checkpoint = {
      id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      turnId,
      messageId,
      label,
      createdAt: Date.now(),
      files,
    };

    this.checkpoints.push(checkpoint);
    return checkpoint;
  }

  async restoreToCheckpoint(
    fs: FileSystemAdapter,
    checkpointId: string
  ): Promise<{ restoredFiles: string[]; removedCheckpoints: number }> {
    const targetIdx = this.checkpoints.findIndex((c) => c.id === checkpointId);
    if (targetIdx === -1) {
      throw new Error(`Checkpoint "${checkpointId}" not found.`);
    }

    // Restore snapshots in reverse chronological order down to and including targetIdx
    const toRollback = this.checkpoints.slice(targetIdx).reverse();
    const restoredSet = new Set<string>();

    for (const cp of toRollback) {
      for (const snap of cp.files) {
        if (snap.existed) {
          await fs.writeFile(snap.path, snap.content);
        } else if (await fs.exists(snap.path)) {
          await fs.deleteFile(snap.path);
        }
        restoredSet.add(snap.path);
      }
    }

    const removedCheckpoints = this.checkpoints.length - targetIdx;
    this.checkpoints = this.checkpoints.slice(0, targetIdx);

    return {
      restoredFiles: Array.from(restoredSet),
      removedCheckpoints,
    };
  }

  async undoLastTurn(fs: FileSystemAdapter): Promise<{ restoredFiles: string[]; checkpointLabel?: string }> {
    if (this.checkpoints.length === 0) {
      return { restoredFiles: [] };
    }
    const last = this.checkpoints[this.checkpoints.length - 1];
    const res = await this.restoreToCheckpoint(fs, last.id);
    return {
      restoredFiles: res.restoredFiles,
      checkpointLabel: last.label,
    };
  }
}
