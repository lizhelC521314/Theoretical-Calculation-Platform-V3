import type { FeedbackStatus } from '../api';

export const FEEDBACK_CATEGORIES = ['建议', '缺陷', '咨询', '其他'] as const;
export const FEEDBACK_PRIORITIES = ['高', '中', '低'] as const;

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending_review: '待受理',
  rejected: '已拒绝',
  todo: '待处理',
  in_progress: '处理中',
  resolved: '已处理',
  closed: '已关闭',
};

/** 状态徽章配色（对应 styles.css 的 .feedback-status-*） */
export const FEEDBACK_STATUS_COLORS: Record<FeedbackStatus, string> = {
  pending_review: 'warn',
  rejected: 'danger',
  todo: 'muted',
  in_progress: 'blue',
  resolved: 'ok',
  closed: 'muted',
};

export const MAX_FEEDBACK_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const ALLOWED_FEEDBACK_EXT = [
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'txt', 'zip', 'rar', '7z',
];

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function fileIsImage(name: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);
}

export function fileToBase64(file: File): Promise<{ name: string; base64: string; size: number; mime: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve({ name: file.name, base64: result, size: file.size, mime: file.type || '' });
    };
    reader.readAsDataURL(file);
  });
}

export function formatDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
