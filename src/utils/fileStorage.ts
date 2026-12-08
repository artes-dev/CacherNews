import { Directory, File, Paths } from 'expo-file-system';

export interface FileStorageAdapter {
  getRootUri(): string;
  resolveUri(relativePath: string): string;
  ensureDir(relativePath: string): Promise<void>;
  exists(relativePath: string): Promise<boolean>;
  writeText(relativePath: string, content: string): Promise<number>;
  readText(relativePath: string): Promise<string>;
  writeBytes(relativePath: string, data: Uint8Array): Promise<number>;
  readBytes(relativePath: string): Promise<Uint8Array>;
  deleteFile(relativePath: string): Promise<void>;
  deleteDir(relativePath: string): Promise<void>;
  getFileSize(relativePath: string): Promise<number>;
  getDirSize(relativePath?: string): Promise<number>;
  listFiles(relativePath?: string): Promise<string[]>;
  getAvailableDiskSpace(): Promise<number | null>;
}

export function normalizeRelativeSegments(relativePath: string): string[] {
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return [];
  const segments = cleaned.split('/').filter((s) => s.length > 0 && s !== '.');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Invalid relative storage path: ${relativePath}`);
    }
  }
  return segments;
}

export class ExpoFileStorageAdapter implements FileStorageAdapter {
  private readonly rootDir: Directory;

  constructor(rootDirName = 'cachernews') {
    this.rootDir = new Directory(Paths.document, rootDirName);
  }

  private ensureRoot(): void {
    if (!this.rootDir.exists) {
      this.rootDir.create({ intermediates: true, idempotent: true });
    }
  }

  private getTargetDirectory(segments: string[]): Directory {
    return segments.length === 0 ? this.rootDir : new Directory(this.rootDir, ...segments);
  }

  private getTargetFile(relativePath: string): File {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) {
      throw new Error('File path cannot be empty');
    }
    return new File(this.rootDir, ...segments);
  }

  getRootUri(): string {
    return this.rootDir.uri.endsWith('/') ? this.rootDir.uri : `${this.rootDir.uri}/`;
  }

  resolveUri(relativePath: string): string {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) return this.getRootUri();
    return new File(this.rootDir, ...segments).uri;
  }

  async ensureDir(relativePath: string): Promise<void> {
    this.ensureRoot();
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) return;
    const dir = this.getTargetDirectory(segments);
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
  }

  async exists(relativePath: string): Promise<boolean> {
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) return this.rootDir.exists;
    const file = new File(this.rootDir, ...segments);
    if (file.exists) return true;
    const dir = new Directory(this.rootDir, ...segments);
    return dir.exists;
  }

  async writeText(relativePath: string, content: string): Promise<number> {
    this.ensureRoot();
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) {
      throw new Error('File path cannot be empty');
    }
    if (segments.length > 1) {
      await this.ensureDir(segments.slice(0, -1).join('/'));
    }
    const file = new File(this.rootDir, ...segments);
    if (!file.exists) {
      file.create({ intermediates: true, overwrite: true });
    }
    await file.write(content);
    return new TextEncoder().encode(content).byteLength;
  }

  async readText(relativePath: string): Promise<string> {
    const file = this.getTargetFile(relativePath);
    return await file.text();
  }

  async writeBytes(relativePath: string, data: Uint8Array): Promise<number> {
    this.ensureRoot();
    const segments = normalizeRelativeSegments(relativePath);
    if (segments.length === 0) {
      throw new Error('File path cannot be empty');
    }
    if (segments.length > 1) {
      await this.ensureDir(segments.slice(0, -1).join('/'));
    }
    const file = new File(this.rootDir, ...segments);
    if (!file.exists) {
      file.create({ intermediates: true, overwrite: true });
    }
    await file.write(data);
    return data.byteLength;
  }

  async readBytes(relativePath: string): Promise<Uint8Array> {
    const file = this.getTargetFile(relativePath);
    return await file.bytes();
  }

  async deleteFile(relativePath: string): Promise<void> {
    const file = this.getTargetFile(relativePath);
    if (file.exists) {
      file.delete();
    }
  }

  async deleteDir(relativePath: string): Promise<void> {
    const segments = normalizeRelativeSegments(relativePath);
    const dir = this.getTargetDirectory(segments);
    if (dir.exists) {
      dir.delete();
    }
  }

  async getFileSize(relativePath: string): Promise<number> {
    const file = this.getTargetFile(relativePath);
    return file.exists ? file.size : 0;
  }

  private computeDirSizeSync(dir: Directory): number {
    if (!dir.exists) return 0;
    let total = 0;
    for (const entry of dir.list()) {
      if (entry instanceof Directory) {
        total += this.computeDirSizeSync(entry);
      } else {
        total += entry.size;
      }
    }
    return total;
  }

  async getDirSize(relativePath = ''): Promise<number> {
    const segments = normalizeRelativeSegments(relativePath);
    const dir = this.getTargetDirectory(segments);
    if (!dir.exists) return 0;
    const direct = dir.size;
    if (typeof direct === 'number' && direct >= 0) {
      return direct;
    }
    return this.computeDirSizeSync(dir);
  }

  async listFiles(relativePath = ''): Promise<string[]> {
    const segments = normalizeRelativeSegments(relativePath);
    const dir = this.getTargetDirectory(segments);
    if (!dir.exists) return [];
    const results: string[] = [];
    const prefix = segments.length > 0 ? `${segments.join('/')}/` : '';

    const walk = (current: Directory, relPrefix: string) => {
      for (const entry of current.list()) {
        if (entry instanceof Directory) {
          walk(entry, `${relPrefix}${entry.name}/`);
        } else {
          results.push(`${relPrefix}${entry.name}`);
        }
      }
    };

    walk(dir, prefix);
    return results;
  }

  async getAvailableDiskSpace(): Promise<number | null> {
    try {
      const space = Paths.availableDiskSpace;
      return typeof space === 'number' && Number.isFinite(space) ? space : null;
    } catch {
      return null;
    }
  }
}
