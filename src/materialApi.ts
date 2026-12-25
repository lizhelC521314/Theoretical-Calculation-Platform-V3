import type { CtrApi, CtrUser, FeedbackRecord } from './api';

export type { CtrUser, FeedbackRecord, FeedbackStatus } from './api';

/** 材料版唯一可用的渲染进程接口。 */
export interface MaterialCtrApi {
  auth: Pick<CtrApi['auth'], 'remembered' | 'register' | 'login'>;
  db: {
    list(p: { libType: 'material' }): ReturnType<CtrApi['db']['list']>;
    readText: CtrApi['db']['readText'];
    remove: CtrApi['db']['remove'];
    ping(): Promise<{ reachable: boolean; root: string; material: string }>;
  };
  material: CtrApi['material'];
  file: Pick<CtrApi['file'], 'save'>;
  feedback: CtrApi['feedback'];
  app: Pick<CtrApi['app'], 'openPath' | 'onCloseRequest' | 'replyClose'>;
}

let browserUser: CtrUser = {
  id: 'browser-demo',
  username: 'demo',
  displayName: '浏览器演示用户',
  role: 'admin',
  createdAt: new Date().toISOString(),
  lastLoginAt: null,
};
let browserPassword = '123456';
const browserFeedback: FeedbackRecord[] = [];

const fallback: MaterialCtrApi = {
  auth: {
    remembered: async () => ({ username: '', password: '', rememberUsername: false, rememberPassword: false }),
    register: async (p) => {
      browserUser = {
        ...browserUser,
        id: `browser-${Date.now()}`,
        username: p.username,
        displayName: p.displayName || p.username,
      };
      browserPassword = p.password;
      return { ok: true, user: browserUser };
    },
    login: async (p) => {
      if (p.username !== browserUser.username || p.password !== browserPassword) {
        return { ok: false, message: '用户名或密码错误' };
      }
      return { ok: true, user: browserUser };
    },
  },
  db: {
    list: async () => ({ ok: false, files: [], message: '浏览器调试模式无法读取材料库共享目录' }),
    readText: async () => ({ ok: false, message: '浏览器调试模式无法读取材料库文件' }),
    remove: async () => ({ ok: false, message: '浏览器调试模式无法删除材料库文件' }),
    ping: async () => ({ reachable: false, root: '', material: '' }),
  },
  material: {
    write: async () => ({ ok: false, message: '浏览器调试模式无法写入材料库' }),
  },
  file: {
    save: async () => ({ ok: false, canceled: true }),
  },
  feedback: {
    list: async (p) => ({
      ok: true,
      records: browserFeedback.filter((r) => !p?.createdBy || r.createdBy === p.createdBy),
      root: '(浏览器调试)',
    }),
    get: async (id) => {
      const record = browserFeedback.find((r) => r.id === id);
      return record ? { ok: true, record } : { ok: false, message: '找不到反馈' };
    },
    create: async (p) => {
      const now = new Date().toISOString();
      const record: FeedbackRecord = {
        schema: 'ctr-feedback-v1',
        id: `FB-${new Date().getFullYear()}-${String(browserFeedback.length + 1).padStart(4, '0')}`,
        title: p.title,
        category: p.category || '建议',
        priority: p.priority || '中',
        description: p.description,
        createdAt: now,
        createdBy: p.createdBy,
        createdByDisplay: p.createdByDisplay || p.createdBy,
        edition: p.edition || '',
        device: 'browser',
        status: 'pending_review',
        decision: null,
        rejectReason: '',
        processingNote: '',
        actionPlan: '',
        processedBy: '',
        processedByDisplay: '',
        processedAt: '',
        updatedAt: now,
        attachments: (p.attachments || []).map((a, i) => ({
          name: a.name,
          storedName: `${i}_${a.name}`,
          size: a.size,
          mime: a.mime,
        })),
        statusHistory: [{
          status: 'pending_review',
          by: p.createdBy,
          byDisplay: p.createdByDisplay || '',
          at: now,
          note: '提交反馈',
        }],
      };
      browserFeedback.unshift(record);
      return { ok: true, record };
    },
    update: async (p) => {
      const record = browserFeedback.find((r) => r.id === p.id);
      if (!record) return { ok: false, message: '找不到反馈' };
      if (p.fields) {
        if (typeof p.fields.rejectReason === 'string') record.rejectReason = p.fields.rejectReason;
        if (typeof p.fields.processingNote === 'string') record.processingNote = p.fields.processingNote;
        if (typeof p.fields.actionPlan === 'string') record.actionPlan = p.fields.actionPlan;
      }
      const now = new Date().toISOString();
      if (p.action === 'reject') record.status = 'rejected';
      else if (p.action === 'accept') record.status = 'todo';
      else if (p.action === 'start') record.status = 'in_progress';
      else if (p.action === 'resolve') record.status = 'resolved';
      else if (p.action === 'close') record.status = 'closed';
      else if (p.action === 'reopen') record.status = 'todo';
      record.processedBy = p.actor.username;
      record.processedByDisplay = p.actor.displayName || p.actor.username;
      record.processedAt = now;
      record.updatedAt = now;
      record.statusHistory.push({
        status: record.status,
        by: p.actor.username,
        byDisplay: record.processedByDisplay,
        at: now,
        note: p.action,
      });
      return { ok: true, record };
    },
    previewAttachment: async () => ({ ok: false, message: '浏览器调试模式无附件' }),
  },
  app: {
    openPath: async () => ({ ok: false, message: '浏览器调试模式无法调用本地程序打开文件' }),
    onCloseRequest: () => () => {},
    replyClose: async () => ({ ok: true }),
  },
};

const desktop = (window as unknown as { ctr?: MaterialCtrApi }).ctr;
export const api: MaterialCtrApi = desktop ?? fallback;
export const isDesktop = !!desktop;
