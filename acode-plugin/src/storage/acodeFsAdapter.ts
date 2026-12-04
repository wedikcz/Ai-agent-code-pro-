import type { FileSystemAdapter } from '../types';
import { validateProjectPath } from '../security/sandboxGuard';

interface AcodeFsOperation {
  lsDir(): Promise<Array<{ name: string; url: string; isDirectory: boolean; isFile: boolean }>>;
  readFile(encoding?: string): Promise<string>;
  writeFile(content: string): Promise<void>;
  createFile(name: string, data?: string): Promise<string>;
  createDirectory(name: string): Promise<string>;
  delete(): Promise<void>;
  moveTo(destUrl: string): Promise<string>;
  renameTo(newName: string): Promise<string>;
  exists(): Promise<boolean>;
}

declare const acode: {
  require: (name: string) => unknown;
};

export class AcodeFileSystemAdapter implements FileSystemAdapter {
  private projectRootUrl: string;

  constructor(projectRootUrl: string) {
    this.projectRootUrl = projectRootUrl.replace(/\/+$/, '');
  }

  getProjectRoot(): string {
    return this.projectRootUrl;
  }

  private getFsOperation(): (url: string) => AcodeFsOperation {
    return acode.require('fsOperation') as (url: string) => AcodeFsOperation;
  }

  private toAbsoluteUrl(relPath: string): string {
    const check = validateProjectPath(this.projectRootUrl, relPath);
    if (!check.ok) {
      throw new Error(check.reason ?? 'Blocked path outside project root.');
    }
    if (check.normalizedPath === '.') return this.projectRootUrl;
    return `${this.projectRootUrl}/${check.normalizedPath}`;
  }

  async listDir(relPath: string): Promise<Array<{ name: string; path: string; isDirectory: boolean; size?: number }>> {
    const fsOp = this.getFsOperation();
    const targetUrl = this.toAbsoluteUrl(relPath);
    const entries = await fsOp(targetUrl).lsDir();
    const prefix = relPath === '.' ? '' : `${relPath.replace(/\/+$/, '')}/`;
    return entries.map((e) => ({
      name: e.name,
      path: `${prefix}${e.name}`,
      isDirectory: Boolean(e.isDirectory),
    }));
  }

  async readFile(relPath: string): Promise<string> {
    const fsOp = this.getFsOperation();
    return fsOp(this.toAbsoluteUrl(relPath)).readFile('utf-8');
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const fsOp = this.getFsOperation();
    const url = this.toAbsoluteUrl(relPath);
    const exists = await fsOp(url).exists();
    if (exists) {
      await fsOp(url).writeFile(content);
      return;
    }

    const parts = relPath.split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) throw new Error('Invalid file path');

    let currentUrl = this.projectRootUrl;
    for (const dir of parts) {
      const nextUrl = `${currentUrl}/${dir}`;
      if (!(await fsOp(nextUrl).exists())) {
        await fsOp(currentUrl).createDirectory(dir);
      }
      currentUrl = nextUrl;
    }
    await fsOp(currentUrl).createFile(fileName, content);
  }

  async deleteFile(relPath: string): Promise<void> {
    const fsOp = this.getFsOperation();
    const url = this.toAbsoluteUrl(relPath);
    if (await fsOp(url).exists()) {
      await fsOp(url).delete();
    }
  }

  async renameOrMove(oldRelPath: string, newRelPath: string): Promise<void> {
    const content = await this.readFile(oldRelPath);
    await this.writeFile(newRelPath, content);
    await this.deleteFile(oldRelPath);
  }

  async exists(relPath: string): Promise<boolean> {
    const fsOp = this.getFsOperation();
    return fsOp(this.toAbsoluteUrl(relPath)).exists();
  }

  async walkFiles(maxDepth = 6): Promise<string[]> {
    const collected: string[] = [];
    const visit = async (dirRel: string, depth: number) => {
      if (depth > maxDepth || collected.length >= 600) return;
      const entries = await this.listDir(dirRel);
      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        if (entry.isDirectory) {
          await visit(entry.path, depth + 1);
        } else {
          collected.push(entry.path);
        }
      }
    };
    await visit('.', 0);
    return collected;
  }

  async isTerminalAvailable(): Promise<boolean> {
    try {
      const term = acode.require('terminal') as { exec?: unknown } | undefined;
      return Boolean(term && typeof term.exec === 'function');
    } catch {
      return false;
    }
  }

  async runTerminalCommand(
    command: string,
    cwdRel = '.'
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const term = acode.require('terminal') as
      | { exec: (cmd: string, opts?: { cwd?: string }) => Promise<{ code?: number; stdout?: string; stderr?: string }> }
      | undefined;

    if (!term || typeof term.exec !== 'function') {
      throw new Error(
        'Acode Terminal plugin is not installed or active. Install Acode Terminal / Termux bridge to run commands.'
      );
    }

    const cwd = this.toAbsoluteUrl(cwdRel);
    const result = await term.exec(command, { cwd });
    return {
      exitCode: result.code ?? 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  }
}
