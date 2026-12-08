import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { type FileStorageAdapter, normalizeRelativeSegments } from './fileStorage';

export class NodeFsStorageAdapter implements FileStorageAdapter {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  private resolveFsPath(relativePath: string): string {
    const segments = normalizeRelativeSegments(relativePath);
    return segments.length === 0 ? this.rootDir : path.join(this.rootDir, ...segments);
  }

  getRootUri(): string {
    const cleaned = this.rootDir.replace(/\\/g, '/').replace(/\/?$/, '/');
    return cleaned.startsWith('file://')
      ? cleaned
      : `file://${cleaned.startsWith('/') ? '' : '/'}${cleaned}`;
  }

  resolveUri(relativePath: string): string {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) return this.getRootUri();
    return `${this.getRootUri()}${segments.join('/')}`;
  }

  async ensureDir(relativePath: string): Promise<void> {
    const target = this.resolveFsPath(relativePath);
    await fs.mkdir(target, { recursive: true });
  }

  async exists(relativePath: string): Promise<boolean> {
    const target = this.resolveFsPath(relativePath);
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  async writeText(relativePath: string, content: string): Promise<number> {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) {
      throw new Error('File path cannot be empty');
    }
    const target = this.resolveFsPath(relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
    return new TextEncoder().encode(content).byteLength;
  }

  async readText(relativePath: string): Promise<string> {
    const target = this.resolveFsPath(relativePath);
    return await fs.readFile(target, 'utf8');
  }

  async writeBytes(relativePath: string, data: Uint8Array): Promise<number> {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) {
      throw new Error('File path cannot be empty');
    }
    const target = this.resolveFsPath(relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    return data.byteLength;
  }

  async readBytes(relativePath: string): Promise<Uint8Array> {
    const target = this.resolveFsPath(relativePath);
    const bytes = await fs.readFile(target);
    return new Uint8Array(bytes);
  }

  async deleteFile(relativePath: string): Promise<void> {
    const target = this.resolveFsPath(relativePath);
    await fs.rm(target, { force: true });
  }

  async deleteDir(relativePath: string): Promise<void> {
    const target = this.resolveFsPath(relativePath);
    await fs.rm(target, { recursive: true, force: true });
  }

  async getFileSize(relativePath: string): Promise<number> {
    const target = this.resolveFsPath(relativePath);
    try {
      const info = await fs.stat(target);
      return info.isFile() ? info.size : 0;
    } catch {
      return 0;
    }
  }

  async getDirSize(relativePath = ''): Promise<number> {
    const target = this.resolveFsPath(relativePath);

    const walk = async (dirPath: string): Promise<number> => {
      let total = 0;
      let entries;
      try {
        entries = await fs.readdir(dirPath, { withFileTypes: true });
      } catch {
        return 0;
      }
      for (const entry of entries) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          total += await walk(full);
        } else if (entry.isFile()) {
          const info = await fs.stat(full);
          total += info.size;
        }
      }
      return total;
    };

    return await walk(target);
  }

  async listFiles(relativePath = ''): Promise<string[]> {
    const segments = normalizeRelativeSegments(relativePath);
    const target = this.resolveFsPath(relativePath);
    const results: string[] = [];

    const walk = async (dirPath: string, relPrefix: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dirPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          await walk(full, `${relPrefix}${entry.name}/`);
        } else if (entry.isFile()) {
          results.push(`${relPrefix}${entry.name}`);
        }
      }
    };

    const prefix = segments.length > 0 ? `${segments.join('/')}/` : '';
    await walk(target, prefix);
    return results;
  }

  async getAvailableDiskSpace(): Promise<number | null> {
    return null;
  }
}
