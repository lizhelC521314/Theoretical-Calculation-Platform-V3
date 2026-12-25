import type { AppData, Quote, Settings } from './types';

export interface ExportResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  message?: string;
}

interface BesteApi {
  data: {
    get(): Promise<AppData | null>;
    set(data: AppData): Promise<{ ok: true } | { ok: false; error: string }>;
  };
  export: {
    xlsx(p: { defaultName: string; quote: Quote; settings: Settings }): Promise<ExportResult>;
    pdf(p: { defaultName: string; html: string }): Promise<ExportResult>;
  };
  app: {
    logoDataUrl(): Promise<string>;
    info(): Promise<{ version: string; dataDir: string }>;
  };
}

declare global {
  interface Window {
    beste?: BesteApi;
  }
}

const STORAGE_KEY = 'beste.quote.data';

/** 读取 LOGO 并转 data URL（桌面版由主进程提供，浏览器模式直接抓取 public/logo.png） */
async function fetchLogoDataUrl(): Promise<string> {
  try {
    const res = await fetch('logo.png');
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
}

/** 浏览器直开时的本地实现，便于界面调试；桌面程序内使用 preload 注入的真实实现 */
const fallback: BesteApi = {
  data: {
    get: async () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? (JSON.parse(raw) as AppData) : null;
      } catch {
        return null;
      }
    },
    set: async (data) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        return { ok: true as const };
      } catch (err) {
        return { ok: false as const, error: String((err as Error)?.message || err) };
      }
    },
  },
  export: {
    xlsx: async () => ({ ok: false, message: '浏览器调试模式不支持导出文件，请在桌面程序中使用' }),
    pdf: async () => ({ ok: false, message: '浏览器调试模式不支持导出文件，请在桌面程序中使用' }),
  },
  app: {
    logoDataUrl: fetchLogoDataUrl,
    info: async () => ({ version: '1.0.0-browser', dataDir: '(浏览器调试)' }),
  },
};

export const api: BesteApi = window.beste ?? fallback;

export const isDesktop = !!window.beste;
