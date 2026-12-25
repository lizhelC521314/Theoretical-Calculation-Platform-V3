const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const authStore = require('./authStore.cjs');
const loginRemember = require('../loginRemember.cjs');
const createFeedbackStore = require('../feedbackStore.cjs');
const { writeMaterialParquet, readMaterialParquet } = require('../materialParquet.cjs');
const DATA_PATHS = require('./dataPaths.json');
const packageJson = require('../../package.json');

const isDev = !app.isPackaged;
const IS_STANDARD = app.isPackaged
  ? packageJson.ctrEdition === 'material-standard'
  : process.env.CTR_EDITION === 'material-standard';
const WINDOW_TITLE = IS_STANDARD ? '材料数据库（标准版）' : '材料数据库';
const MATERIAL_ROOT = DATA_PATHS.standardMaterialRoot;
const FEEDBACK_ROOT = DATA_PATHS.feedbackRoot;
const feedbackStore = createFeedbackStore({ root: FEEDBACK_ROOT });

let mainWindow = null;
let allowClose = false;
let closeReplyTimer = null;
const CLOSE_REPLY_TIMEOUT = 3000;

function clearCloseReplyTimer() {
  if (closeReplyTimer) {
    clearTimeout(closeReplyTimer);
    closeReplyTimer = null;
  }
}

function createWindow() {
  allowClose = false;
  clearCloseReplyTimer();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    title: WINDOW_TITLE,
    backgroundColor: '#f5f7fa',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: !(IS_STANDARD && app.isPackaged),
    },
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173/material.html');
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'material.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev ? url.startsWith('http://localhost:5173') : url.startsWith('file://');
    if (!allowed) event.preventDefault();
  });

  mainWindow.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send('app:closeRequest');
    } catch (err) {
      console.warn('发送关闭确认请求失败：', (err && err.message) || err);
      allowClose = true;
      mainWindow.close();
      return;
    }
    clearCloseReplyTimer();
    closeReplyTimer = setTimeout(() => {
      closeReplyTimer = null;
      allowClose = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    }, CLOSE_REPLY_TIMEOUT);
  });

  mainWindow.on('closed', () => {
    clearCloseReplyTimer();
    allowClose = false;
    mainWindow = null;
  });

  if (IS_STANDARD && app.isPackaged && typeof mainWindow.setContentProtection === 'function') {
    try {
      mainWindow.setContentProtection(true);
    } catch (err) {
      console.warn('开启窗口内容保护失败：', (err && err.message) || err);
    }
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      out[current] = await fn(items[current], current);
    }
  });
  await Promise.all(workers);
  return out;
}

const shareProbeCache = new Map();

function shareRootOf(dir) {
  try {
    return path.parse(dir).root || '';
  } catch {
    return '';
  }
}

async function probeShare(root, timeoutMs = 3000) {
  if (!root) return true;
  const now = Date.now();
  const hit = shareProbeCache.get(root);
  if (hit && now - hit.at < (hit.ok ? 30000 : 3000)) return hit.ok;
  let timer = null;
  let ok = false;
  try {
    await Promise.race([
      fsp.stat(root),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
    ok = true;
  } catch {
    ok = false;
  } finally {
    if (timer) clearTimeout(timer);
  }
  shareProbeCache.set(root, { ok, at: now });
  return ok;
}

function offlineMessage(dir) {
  return `无法访问共享盘 ${shareRootOf(dir)}，请检查网络连接或共享盘是否在线`;
}

async function readdirStatus(dir) {
  try {
    return { state: 'ok', names: await fsp.readdir(dir) };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return (await probeShare(shareRootOf(dir)))
        ? { state: 'missing', names: [] }
        : { state: 'unreachable', names: [], message: offlineMessage(dir) };
    }
    const reason = (err && (err.code || err.message)) || '未知错误';
    return {
      state: 'unreachable',
      names: [],
      message: `无法访问共享盘 ${shareRootOf(dir)}（${reason}），请检查网络或访问权限`,
    };
  }
}

function isInAnyRoot(target, roots) {
  const resolvedTarget = path.resolve(target);
  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    if (resolvedTarget === resolvedRoot) return true;
    const relative = path.relative(resolvedRoot, resolvedTarget);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    return true;
  }
  return false;
}

ipcMain.handle('auth:remembered', () => loginRemember.read(safeStorage, app.getPath('userData')));

ipcMain.handle('auth:register', (_event, payload) => {
  try {
    return authStore.register(payload || {});
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('auth:login', (_event, payload) => {
  const username = String((payload && payload.username) || '').trim();
  const password = String((payload && payload.password) || '');
  let result;
  try {
    result = authStore.login(payload || {});
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
  if (!result.ok) return result;

  let rememberWarning = '';
  try {
    const saved = loginRemember.save(safeStorage, app.getPath('userData'), payload || {}, username, password);
    rememberWarning = saved.warning;
  } catch (err) {
    rememberWarning = `登录成功，但登录偏好保存失败：${String((err && err.message) || err)}`;
  }
  return { ...result, rememberWarning };
});

ipcMain.handle('material:write', async (_event, payload) => {
  try {
    if (IS_STANDARD) return { ok: false, message: '标准版为只读浏览，不允许写入材料库' };
    const { record, fileName, overwrite } = payload || {};
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return { ok: false, message: '材料记录为空' };
    }
    if (
      !fileName ||
      typeof fileName !== 'string' ||
      /[\\/]/.test(fileName) ||
      fileName.includes('..') ||
      !/\.parquet$/i.test(fileName)
    ) {
      return { ok: false, message: '材料库文件必须为纯 .parquet 文件名' };
    }
    ensureDir(MATERIAL_ROOT);
    const filePath = path.join(MATERIAL_ROOT, fileName);
    await writeMaterialParquet(filePath, record, overwrite === true);
    return { ok: true, filePath, targetDir: MATERIAL_ROOT };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { ok: false, exists: true, message: '同名记录已存在' };
    }
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('db:list', async (_event, payload) => {
  try {
    if (!payload || payload.libType !== 'material') return { ok: false, message: '未知库类型' };
    const listed = await readdirStatus(MATERIAL_ROOT);
    if (listed.state === 'unreachable') {
      return { ok: false, dir: MATERIAL_ROOT, files: [], message: listed.message };
    }
    if (listed.state === 'missing') return { ok: true, dir: MATERIAL_ROOT, files: [] };
    const files = (
      await mapLimit(
        listed.names.filter((name) => /\.(parquet|json)$/i.test(name)),
        8,
        async (name) => {
          const fullPath = path.join(MATERIAL_ROOT, name);
          try {
            const stat = await fsp.stat(fullPath);
            return { name, size: stat.size, mtime: stat.mtime.toISOString(), fullPath };
          } catch {
            return null;
          }
        },
      )
    )
      .filter(Boolean)
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
    return { ok: true, dir: MATERIAL_ROOT, files };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('db:readText', async (_event, payload) => {
  try {
    const fullPath = String((payload && payload.fullPath) || '');
    if (!fullPath || !fs.existsSync(fullPath)) return { ok: false, message: '文件不存在' };
    if (!isInAnyRoot(fullPath, [MATERIAL_ROOT])) {
      return { ok: false, message: '仅允许读取材料库目录内的归档文件' };
    }
    if (/\.parquet$/i.test(fullPath)) {
      const record = await readMaterialParquet(fullPath);
      if (!record) return { ok: false, message: 'Parquet 记录为空或格式不正确' };
      return { ok: true, text: JSON.stringify(record) };
    }
    if (!/\.(json|csv|txt)$/i.test(fullPath)) {
      return { ok: false, message: '仅支持文本类归档文件' };
    }
    return { ok: true, text: await fsp.readFile(fullPath, 'utf8') };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('db:delete', async (_event, payload) => {
  try {
    if (IS_STANDARD) return { ok: false, message: '标准版为只读浏览，不允许删除归档文件' };
    const fullPath = String((payload && payload.fullPath) || '');
    if (!fullPath || !fs.existsSync(fullPath)) return { ok: false, message: '文件不存在' };
    if (!isInAnyRoot(fullPath, [MATERIAL_ROOT])) {
      return { ok: false, message: '仅允许删除材料库目录内的归档文件' };
    }
    await fsp.unlink(fullPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('db:ping', async () => {
  const reachable = await probeShare(shareRootOf(MATERIAL_ROOT));
  return { reachable, root: MATERIAL_ROOT, material: MATERIAL_ROOT };
});

ipcMain.handle('export:save', async (_event, payload) => {
  try {
    const { defaultName, content, buffer, encoding } = payload || {};
    let data = content;
    if (buffer instanceof ArrayBuffer) data = Buffer.from(buffer);
    else if (buffer) data = Buffer.from(buffer);
    if (data == null) return { ok: false, message: '无内容可写' };
    const bytes = Buffer.isBuffer(data)
      ? data
      : Buffer.from(data, encoding === 'base64' ? 'base64' : 'utf8');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出文件',
      defaultPath: defaultName || 'file.txt',
      filters: [{ name: '所有文件', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fsp.writeFile(result.filePath, bytes);
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('feedback:list', async (_event, payload) => {
  try {
    const records = feedbackStore.list({
      createdBy: payload && payload.createdBy ? String(payload.createdBy) : '',
    });
    return { ok: true, records, root: FEEDBACK_ROOT };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err), root: FEEDBACK_ROOT };
  }
});

ipcMain.handle('feedback:get', async (_event, payload) => {
  try {
    const id = String((payload && payload.id) || '');
    const record = feedbackStore.get(id);
    if (!record) return { ok: false, message: `找不到反馈 ${id}` };
    return { ok: true, record };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('feedback:create', async (_event, payload) => {
  try {
    return feedbackStore.create(payload || {});
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('feedback:update', async (_event, payload) => {
  try {
    if (IS_STANDARD) {
      return { ok: false, message: '标准版仅可提交反馈与查看处理结果，不能处理反馈' };
    }
    const { id, action, fields, actor } = payload || {};
    if (!id) return { ok: false, message: '缺少反馈编号' };
    return feedbackStore.update(String(id), String(action || 'edit'), fields || {}, actor || {});
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('feedback:previewAttachment', async (_event, payload) => {
  try {
    const { id, storedName } = payload || {};
    const result = feedbackStore.previewAttachment(String(id || ''), String(storedName || ''));
    if (!result) return { ok: false, message: '附件不存在' };
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('app:openPath', async (_event, filePath) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: '文件不存在或无法访问' };
    if (!isInAnyRoot(filePath, [MATERIAL_ROOT, FEEDBACK_ROOT])) {
      return { ok: false, message: '仅允许打开材料库或反馈目录内的文件或文件夹' };
    }
    if (IS_STANDARD) {
      let stat = null;
      try {
        stat = fs.statSync(filePath);
      } catch {
        stat = null;
      }
      if (!stat || stat.isFile()) {
        return {
          ok: false,
          blocked: true,
          message: '标准版禁止用外部程序打开文件，请在软件内预览（预览已禁止截屏）',
        };
      }
    }
    const errorMessage = await shell.openPath(filePath);
    if (errorMessage) return { ok: false, message: errorMessage };
    return { ok: true };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

ipcMain.handle('app:closeReply', (_event, action) => {
  if (action === 'pending') {
    clearCloseReplyTimer();
    return { ok: true };
  }
  if (action === 'cancel') {
    clearCloseReplyTimer();
    allowClose = false;
    return { ok: true };
  }
  if (action === 'save' || action === 'discard') {
    clearCloseReplyTimer();
    allowClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return { ok: true };
  }
  return { ok: false, message: '未知的关闭操作' };
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  authStore.init(app.getPath('userData'));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
