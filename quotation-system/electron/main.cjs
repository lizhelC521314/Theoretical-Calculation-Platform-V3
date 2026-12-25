const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const store = require('./store.cjs');
const { buildQuoteWorkbook } = require('./exporters.cjs');

const LOG_FILE = path.join(os.tmpdir(), 'beste-quotation-main.log');
function log(...args) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${args.join(' ')}\n`, 'utf8');
  } catch {
    /* 日志失败不影响运行 */
  }
}

process.on('uncaughtException', (err) => log('uncaughtException', (err && err.stack) || String(err)));
process.on('unhandledRejection', (err) => log('unhandledRejection', (err && err.stack) || String(err)));

log('boot', process.execPath, app.getAppPath());

/**
 * 选择可写的用户数据目录：默认 %APPDATA%，若被系统策略限制则退回临时目录。
 * 必须在 requestSingleInstanceLock() 之前设置，否则锁文件创建失败会导致进程直接退出。
 */
function prepareUserDataDir() {
  const defaultDir = app.getPath('userData');
  const tempDir = app.getPath('temp');
  const candidates = [defaultDir, path.join(tempDir, 'BESTE报价系统')];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write-probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      app.setPath('userData', dir);
      log('userData', dir);
      return dir;
    } catch (err) {
      log('userData unavailable', dir, (err && err.message) || String(err));
    }
  }
  log('no writable userData directory');
  return null;
}

prepareUserDataDir();

const PRODUCT_TITLE = 'BESTE 报价系统';
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5184';

let mainWindow = null;

function logoPath() {
  // 开发态读取 public/，打包后 Vite 会把 public 内容复制到 dist/
  return app.isPackaged
    ? path.join(__dirname, '..', 'dist', 'logo.png')
    : path.join(__dirname, '..', 'public', 'logo.png');
}

function iconPath() {
  const p = path.join(__dirname, '..', 'build', 'icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 700,
    title: PRODUCT_TITLE,
    backgroundColor: '#f4f7fb',
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 禁止应用内跳转外部页面 / 新开窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const current = mainWindow.webContents.getURL();
    if (url !== current) e.preventDefault();
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html')).catch((err) => log('loadFile failed', err));
  } else {
    mainWindow.loadURL(DEV_URL).catch((err) => log('loadURL failed', err));
  }

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => log('did-fail-load', code, desc, url));
  mainWindow.webContents.on('render-process-gone', (_e, details) => log('render-process-gone', JSON.stringify(details)));
  mainWindow.once('ready-to-show', () => log('ready-to-show'));

  mainWindow.on('closed', () => {
    log('window closed');
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
log('single instance lock', gotLock);
if (!gotLock) {
  log('another instance is running, quit');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    log('whenReady, userData=', app.getPath('userData'));
    store.init(app.getPath('userData'));
    log('store initialized');
    createWindow();
    log('window created');

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((err) => log('whenReady failed', (err && err.stack) || String(err)));
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- 数据 ----------
ipcMain.handle('data:get', () => store.getData());

ipcMain.handle('data:set', (_e, data) => {
  try {
    return { ok: true, data: store.setData(data) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// ---------- 应用信息 / LOGO ----------
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  dataDir: app.getPath('userData'),
}));

ipcMain.handle('app:logo', () => {
  try {
    const p = logoPath();
    if (!fs.existsSync(p)) return '';
    return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
  } catch {
    return '';
  }
});

// ---------- 导出 Excel ----------
ipcMain.handle('export:xlsx', async (_e, payload) => {
  const { defaultName, quote, settings } = payload || {};
  if (!quote) return { ok: false, message: '缺少报价单数据' };
  const name = String(defaultName || '报价单.xlsx').replace(/\.xlsx$/i, '') + '.xlsx';
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '导出报价单 Excel',
    defaultPath: name,
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  try {
    const buffer = await buildQuoteWorkbook(quote, settings || {}, logoPath());
    fs.writeFileSync(res.filePath, buffer);
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
});

// ---------- 导出 PDF ----------
ipcMain.handle('export:pdf', async (_e, payload) => {
  const { defaultName, html } = payload || {};
  if (!html) return { ok: false, message: '缺少报价单内容' };
  const name = String(defaultName || '报价单.pdf').replace(/\.pdf$/i, '') + '.pdf';
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '导出报价单 PDF',
    defaultPath: name,
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };

  const tmpHtml = path.join(app.getPath('temp'), `beste-quote-${Date.now()}.html`);
  const win = new BrowserWindow({
    show: false,
    width: 794,
    height: 1123,
    webPreferences: { sandbox: true },
  });
  try {
    fs.writeFileSync(tmpHtml, html, 'utf8');
    await win.loadFile(tmpHtml);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
    fs.writeFileSync(res.filePath, pdf);
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  } finally {
    if (!win.isDestroyed()) win.destroy();
    try {
      fs.unlinkSync(tmpHtml);
    } catch {
      /* 临时文件清理失败可忽略 */
    }
  }
});
