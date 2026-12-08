export function formatRelativeTime(epochSeconds: number, nowMs: number = Date.now()): string {
  const nowSec = Math.floor(nowMs / 1000);
  const diff = Math.max(0, nowSec - epochSeconds);

  if (diff < 45) return 'just now';
  if (diff < 3600) {
    const mins = Math.max(1, Math.floor(diff / 60));
    return `${mins}m ago`;
  }
  if (diff < 86400) {
    const hours = Math.floor(diff / 3600);
    return `${hours}h ago`;
  }
  if (diff < 2592000) {
    const days = Math.floor(diff / 86400);
    return `${days}d ago`;
  }
  if (diff < 31536000) {
    const months = Math.max(1, Math.floor(diff / 2592000));
    return `${months}mo ago`;
  }
  const years = Math.max(1, Math.floor(diff / 31536000));
  return `${years}y ago`;
}

export function formatAccountAge(createdEpochSeconds: number, nowMs: number = Date.now()): string {
  const nowSec = Math.floor(nowMs / 1000);
  const diff = Math.max(0, nowSec - createdEpochSeconds);
  const days = Math.floor(diff / 86400);
  if (days < 30) {
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) {
    return `${months} ${months === 1 ? 'month' : 'months'}`;
  }
  const years = Math.floor(days / 365);
  return `${years} ${years === 1 ? 'year' : 'years'}`;
}

export function estimateReadTime(wordCount: number): number {
  if (!Number.isFinite(wordCount) || wordCount <= 0) return 1;
  return Math.max(1, Math.round(wordCount / 220));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return 'Never';
  const d = new Date(epochMs);
  return d.toLocaleString();
}
