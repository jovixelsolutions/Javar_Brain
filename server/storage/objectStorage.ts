import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { BrainConfig } from '../config.ts';

export interface StoredObjectResult {
  objectKey: string;
  sha256: string;
  byteSize: number;
  deduplicated: boolean;
}

export interface FileValidationResult {
  valid: boolean;
  quarantined: boolean;
  reason?: string;
  detectedModality: 'image' | 'audio' | 'video' | 'document' | 'map' | 'illustration';
}

export interface ObjectStorageAdapter {
  putObject(buffer: Buffer, mimeType: string, filename: string): StoredObjectResult;
  getObject(objectKey: string): Buffer | null;
  quarantineObject(buffer: Buffer, filename: string, reason: string): string;
  deleteObjectIfUnreferenced(objectKey: string, remainingRefs: number): boolean;
  getStorageStats(): {
    totalFiles: number;
    physicalBytes: number;
    quarantinedFiles: number;
    freeDiskBytes: number;
    totalDiskBytes: number;
  };
}

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.msi', '.scr', '.vbs', '.ps1', '.jar', '.com',
]);

export class LocalFilesystemObjectStorage implements ObjectStorageAdapter {
  private readonly rootDir: string;
  private readonly quarantineDir: string;

  constructor(config: BrainConfig) {
    this.rootDir = config.objectStorageDir;
    this.quarantineDir = config.quarantineDir;
    fs.mkdirSync(this.rootDir, { recursive: true });
    fs.mkdirSync(this.quarantineDir, { recursive: true });
  }

  public validateFile(buffer: Buffer, filename: string, mimeType: string, maxBytes: number): FileValidationResult {
    const ext = path.extname(filename).toLowerCase();
    const modality = this.inferModality(ext, mimeType);

    if (buffer.length === 0) {
      return { valid: false, quarantined: false, reason: 'Empty file payload rejected.', detectedModality: modality };
    }
    if (buffer.length > maxBytes) {
      return { valid: false, quarantined: false, reason: `File exceeds maximum allowed size (${maxBytes} bytes).`, detectedModality: modality };
    }

    // Check blocked executable extensions
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return {
        valid: false,
        quarantined: true,
        reason: `Blocked executable extension (${ext}) isolated to quarantine.`,
        detectedModality: modality,
      };
    }

    // Check MZ / ELF executable magic bytes
    if (buffer.length >= 4) {
      const isPE = buffer[0] === 0x4d && buffer[1] === 0x5a; // MZ
      const isELF = buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46;
      if (isPE || isELF) {
        return {
          valid: false,
          quarantined: true,
          reason: 'Binary executable magic header detected; isolated to quarantine.',
          detectedModality: modality,
        };
      }
    }

    // Check SVG for embedded <script> tags
    if (ext === '.svg' || mimeType === 'image/svg+xml') {
      const text = buffer.toString('utf8', 0, Math.min(buffer.length, 65536)).toLowerCase();
      if (text.includes('<script') || text.includes('javascript:')) {
        return {
          valid: false,
          quarantined: true,
          reason: 'Active script payload detected inside SVG; isolated to quarantine.',
          detectedModality: 'illustration',
        };
      }
    }

    return { valid: true, quarantined: false, detectedModality: modality };
  }

  public inferModality(ext: string, mimeType: string): 'image' | 'audio' | 'video' | 'document' | 'map' | 'illustration' {
    if (ext === '.svg' || ext === '.ai' || ext === '.psd' || mimeType === 'image/svg+xml') {
      return 'illustration';
    }
    if (ext === '.geojson' || ext === '.kml' || mimeType === 'application/geo+json' || mimeType === 'application/vnd.google-earth.kml+xml') {
      return 'map';
    }
    if (mimeType.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tiff', '.tif'].includes(ext)) {
      return 'image';
    }
    if (mimeType.startsWith('audio/') || ['.mp3', '.wav', '.aac', '.flac', '.ogg', '.m4a'].includes(ext)) {
      return 'audio';
    }
    if (mimeType.startsWith('video/') || ['.mp4', '.mov', '.webm', '.avi', '.mkv'].includes(ext)) {
      return 'video';
    }
    return 'document';
  }

  public putObject(buffer: Buffer, _mimeType: string, filename: string): StoredObjectResult {
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const ext = path.extname(filename).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin';
    const prefix = sha256.slice(0, 2);
    const dir = path.join(this.rootDir, prefix);
    fs.mkdirSync(dir, { recursive: true });
    const objectKey = `${prefix}/${sha256}${ext}`;
    const fullPath = path.join(this.rootDir, objectKey);

    let deduplicated = false;
    if (fs.existsSync(fullPath)) {
      deduplicated = true;
    } else {
      fs.writeFileSync(fullPath, buffer);
    }

    return {
      objectKey,
      sha256,
      byteSize: buffer.length,
      deduplicated,
    };
  }

  public getObject(objectKey: string): Buffer | null {
    const safeRel = path.normalize(objectKey).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(this.rootDir, safeRel);
    if (!fullPath.startsWith(this.rootDir) || !fs.existsSync(fullPath)) {
      return null;
    }
    return fs.readFileSync(fullPath);
  }

  public quarantineObject(buffer: Buffer, filename: string, reason: string): string {
    const id = `QUAR_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
    const qPath = path.join(this.quarantineDir, `${id}_${safeName}`);
    fs.writeFileSync(qPath, buffer);
    fs.writeFileSync(`${qPath}.reason.txt`, `${new Date().toISOString()}\n${reason}\n`);
    return qPath;
  }

  public deleteObjectIfUnreferenced(objectKey: string, remainingRefs: number): boolean {
    if (remainingRefs > 0) return false;
    const safeRel = path.normalize(objectKey).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(this.rootDir, safeRel);
    if (fullPath.startsWith(this.rootDir) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
      return true;
    }
    return false;
  }

  public getStorageStats(): {
    totalFiles: number;
    physicalBytes: number;
    quarantinedFiles: number;
    freeDiskBytes: number;
    totalDiskBytes: number;
  } {
    let totalFiles = 0;
    let physicalBytes = 0;

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else {
          totalFiles += 1;
          physicalBytes += fs.statSync(p).size;
        }
      }
    };
    walk(this.rootDir);

    let quarantinedFiles = 0;
    if (fs.existsSync(this.quarantineDir)) {
      quarantinedFiles = fs.readdirSync(this.quarantineDir).filter((f) => !f.endsWith('.reason.txt')).length;
    }

    let freeDiskBytes = 0;
    let totalDiskBytes = 0;
    try {
      const stats = fs.statfsSync(this.rootDir);
      freeDiskBytes = Number(stats.bavail) * Number(stats.bsize);
      totalDiskBytes = Number(stats.blocks) * Number(stats.bsize);
    } catch {
      freeDiskBytes = 0;
      totalDiskBytes = 0;
    }

    return { totalFiles, physicalBytes, quarantinedFiles, freeDiskBytes, totalDiskBytes };
  }
}
