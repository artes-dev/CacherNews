const textFiles = new Map<string, string>();
const binaryFiles = new Map<string, Uint8Array>();
const dirs = new Set<string>(['file:///mock-doc', 'file:///mock-cache', 'file:///mock-bundle']);

function joinUri(parts: (string | { uri: string })[]): string {
  const strings = parts.map((p) => (typeof p === 'string' ? p : p.uri));
  let joined = strings.join('/').replace(/([^:]\/)\/+/g, '$1');
  if (!joined.startsWith('file://')) {
    joined = 'file://' + (joined.startsWith('/') ? '' : '/') + joined;
  }
  return joined.replace(/\/+$/, '');
}

export class Directory {
  readonly uri: string;
  constructor(...uris: (string | File | Directory)[]) {
    this.uri = joinUri(uris);
  }
  get exists(): boolean {
    return dirs.has(this.uri);
  }
  get name(): string {
    return this.uri.split('/').pop() ?? '';
  }
  get size(): number | null {
    if (!this.exists) return null;
    let total = 0;
    const prefix = this.uri + '/';
    for (const [k, v] of textFiles) {
      if (k.startsWith(prefix)) total += new TextEncoder().encode(v).byteLength;
    }
    for (const [k, v] of binaryFiles) {
      if (k.startsWith(prefix)) total += v.byteLength;
    }
    return total;
  }
  create(_options?: { intermediates?: boolean; overwrite?: boolean; idempotent?: boolean }): void {
    dirs.add(this.uri);
  }
  delete(): void {
    const prefix = this.uri + '/';
    dirs.delete(this.uri);
    for (const d of [...dirs]) {
      if (d.startsWith(prefix)) dirs.delete(d);
    }
    for (const k of [...textFiles.keys()]) {
      if (k.startsWith(prefix)) textFiles.delete(k);
    }
    for (const k of [...binaryFiles.keys()]) {
      if (k.startsWith(prefix)) binaryFiles.delete(k);
    }
  }
  list(): (Directory | File)[] {
    const prefix = this.uri + '/';
    const seen = new Set<string>();
    const out: (Directory | File)[] = [];
    for (const d of dirs) {
      if (d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        const seg = rest.split('/')[0];
        if (seg && !seen.has(prefix + seg)) {
          seen.add(prefix + seg);
          out.push(new Directory(prefix + seg));
        }
      }
    }
    for (const f of new Set([...textFiles.keys(), ...binaryFiles.keys()])) {
      if (f.startsWith(prefix)) {
        const rest = f.slice(prefix.length);
        if (!rest.includes('/')) {
          out.push(new File(f));
        }
      }
    }
    return out;
  }
}

export class File {
  readonly uri: string;
  constructor(...uris: (string | File | Directory)[]) {
    this.uri = joinUri(uris);
  }
  get exists(): boolean {
    return textFiles.has(this.uri) || binaryFiles.has(this.uri);
  }
  get name(): string {
    return this.uri.split('/').pop() ?? '';
  }
  get size(): number {
    const txt = textFiles.get(this.uri);
    if (txt !== undefined) return new TextEncoder().encode(txt).byteLength;
    const bin = binaryFiles.get(this.uri);
    if (bin !== undefined) return bin.byteLength;
    return 0;
  }
  get parentDirectory(): Directory {
    const idx = this.uri.lastIndexOf('/');
    return new Directory(idx > 7 ? this.uri.slice(0, idx) : 'file:///');
  }
  create(_options?: { intermediates?: boolean; overwrite?: boolean }): void {
    dirs.add(this.parentDirectory.uri);
    if (!this.exists) {
      textFiles.set(this.uri, '');
    }
  }
  async write(content: string | Uint8Array | ArrayBuffer): Promise<void> {
    dirs.add(this.parentDirectory.uri);
    if (typeof content === 'string') {
      binaryFiles.delete(this.uri);
      textFiles.set(this.uri, content);
    } else {
      textFiles.delete(this.uri);
      const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
      binaryFiles.set(this.uri, new Uint8Array(bytes));
    }
  }
  async text(): Promise<string> {
    const txt = textFiles.get(this.uri);
    if (txt !== undefined) return txt;
    const bin = binaryFiles.get(this.uri);
    if (bin !== undefined) return new TextDecoder().decode(bin);
    throw new Error(`File not found: ${this.uri}`);
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    const bin = binaryFiles.get(this.uri);
    if (bin !== undefined) return new Uint8Array(bin);
    const txt = textFiles.get(this.uri);
    if (txt !== undefined) return new TextEncoder().encode(txt);
    throw new Error(`File not found: ${this.uri}`);
  }
  delete(): void {
    textFiles.delete(this.uri);
    binaryFiles.delete(this.uri);
  }
}

export class Paths {
  static get document(): Directory {
    return new Directory('file:///mock-doc');
  }
  static get cache(): Directory {
    return new Directory('file:///mock-cache');
  }
  static get bundle(): Directory {
    return new Directory('file:///mock-bundle');
  }
  static get totalDiskSpace(): number {
    return 16 * 1024 * 1024 * 1024;
  }
  static get availableDiskSpace(): number {
    return 8 * 1024 * 1024 * 1024;
  }
}

export function __resetMockFileSystem(): void {
  textFiles.clear();
  binaryFiles.clear();
  dirs.clear();
  dirs.add('file:///mock-doc');
  dirs.add('file:///mock-cache');
  dirs.add('file:///mock-bundle');
}
