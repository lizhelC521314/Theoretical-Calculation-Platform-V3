/**
 * CAE_AI（Abaqus 自动计算 + 自动出报告）主进程集成。
 *
 * 功能脚本原样保存在 src/ai/CAE_AI/abaqus，打包时经 extraResources 复制到
 * resources/CAE_AI/abaqus。本模块负责：
 *   1. 生成 job.json（把界面上选择的 INP / 工作目录 / 模板 / 计算参数写成 Abaqus 任务配置）
 *   2. 调用 CAE-AI_run.bat 执行「模型准备 / 求解并出报告 / 仅重出报告」，流式回传日志
 *   3. INP 材料检查与回写、错误单元删除（与启动器 cae_ai_gui.ps1 同规则）
 * 科研版与材料数据库版共用本模块，避免两份主进程各写一套调用逻辑。
 */
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { spawn } = require('node:child_process');
const {
  parseInpName,
  buildReportTitle,
  reportFileBase,
  buildJobName,
} = require('./caeAiInpName.cjs');
const { testInpMaterials, writeInpMaterials, removeInpElements } = require('./inpMaterials.cjs');
const { read: readPrefs, write: writePrefs } = require('./caeAiPrefs.cjs');

const TEMPLATE_NAME = '模态分析报告-版本号-日期.pptx';
const RUN_MODES = new Set(['solve', 'prepare', 'report']);

/** 功能脚本根目录：开发态取仓库源码，安装包内取 extraResources 副本 */
function caeAiRoot(app) {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'CAE_AI', 'abaqus')
    : path.join(__dirname, '..', 'src', 'ai', 'CAE_AI', 'abaqus');
}

/** 与批处理保持一致：先 PATH，再 SIMULIA 默认安装目录 */
function findAbaqus() {
  const names = ['abaqus.bat', 'abaqus.cmd'];
  const dirs = String(process.env.PATH || '')
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  const simulia = process.env.SIMULIA || '';
  const candidates = [
    simulia ? path.join(simulia, 'Commands', 'abaqus.bat') : '',
    'd:\\SIMULIA\\Commands\\abaqus.bat',
    'c:\\SIMULIA\\Commands\\abaqus.bat',
    'd:\\SIMULIA\\Commands\\abq2026.bat',
    'c:\\SIMULIA\\Commands\\abq2026.bat',
    'd:\\SIMULIA\\Commands\\abq2025.bat',
    'd:\\SIMULIA\\Commands\\abq2023.bat',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

/** INP 文件名转任务名：去掉 Windows 不允许的字符，保留中文 */
function safeFileStem(filePath) {
  const stem = path.basename(String(filePath), path.extname(String(filePath)));
  return stem.replace(/[\\/:*?"<>|]/g, '_').trim() || 'MODAL';
}

/** job.json 内统一使用正斜杠，Abaqus 侧对反斜杠转义更敏感 */
const slashed = (p) => String(p).replace(/\\/g, '/');

/** 界面值优先，留空回退文件名解析值（与 CAE-AI 启动器 Build-Job 一致） */
function preferUi(value, parsed) {
  const v = String(value || '').trim();
  return v || String(parsed || '');
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isInDir(target, dir) {
  const t = path.resolve(target);
  const d = path.resolve(dir);
  if (t === d) return true;
  const rel = path.relative(d, t);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 两个 INP 是否同一文件：文件名一致；都能取到文件大小时大小也必须一致（对应 Test-SameInp） */
function sameInp(a, b) {
  if (!a || !b) return true;
  if (path.basename(String(a)).toLowerCase() !== path.basename(String(b)).toLowerCase()) return false;
  try {
    if (fs.existsSync(a) && fs.existsSync(b) && fs.statSync(a).size !== fs.statSync(b).size) return false;
  } catch {
    /* 取不到大小按文件名判断 */
  }
  return true;
}

/** 临时目录默认值：%TEMP%\CAE-AI（与启动器一致） */
function defaultTempDir() {
  return path.join(os.tmpdir(), 'CAE-AI');
}

function toInt(value, fallback) {
  const n = parseInt(String(value), 10);
  return Number.isFinite(n) ? n : fallback;
}

function toNumber(value, fallback) {
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 按启动器 Build-Job 的规则组装 job.json：
 * 界面值优先，留空回退 INP 文件名解析值；作业名 = 项目代号-版本-日期（纯 ASCII）。
 * 返回 { ok: true, job, workDir, reportPath, jobPath } 或 { ok: false, message }
 */
function buildJobObject(base, payload) {
  const p = payload || {};
  const inp = String(p.inp || '');
  const workDir = String(p.workDir || '');
  const template = String(p.template || '');
  if (!inp || !fs.existsSync(inp) || !/\.inp$/i.test(inp)) {
    return { ok: false, message: '请选择存在的 .inp 输入文件' };
  }
  if (!workDir || !path.isAbsolute(workDir)) {
    return { ok: false, message: '请选择工作目录' };
  }
  if (!template || !fs.existsSync(template)) {
    return { ok: false, message: '报告模板不存在，请重新选择' };
  }

  const cpus = toInt(p.cpus, 32);
  if (cpus < 1 || cpus > 256) return { ok: false, message: 'CPU 核数需为 1~256 的整数' };
  const memGb = toInt(p.memGb, 0);
  if (memGb < 0) return { ok: false, message: '内存需为 0 或正整数 (GB)' };
  const numEigen = toInt(p.numEigen, 12);
  if (numEigen < 1 || numEigen > 200) return { ok: false, message: '模态阶数需为 1~200 的整数' };
  const filterMinHz = toNumber(p.filterMinHz, 1);
  if (filterMinHz < 0) return { ok: false, message: '过滤下限需为非负数字' };
  const targetText = String(p.targetHz === null || p.targetHz === undefined ? '' : p.targetHz).trim();
  const targetHz = targetText === '' ? null : toNumber(targetText, NaN);
  if (targetText !== '' && (!Number.isFinite(targetHz) || targetHz <= 0)) {
    return { ok: false, message: '一阶目标频率需为正数，留空表示不判定' };
  }
  const abaqusVersion = ['auto', '2023', '2025', '2026'].includes(String(p.abaqusVersion))
    ? String(p.abaqusVersion)
    : 'auto';

  const parsed = parseInpName(inp);
  const customer = preferUi(p.customer, parsed.customer);
  const project = preferUi(p.project, parsed.project);
  const product = preferUi(p.product, parsed.product);
  const version = preferUi(p.version, parsed.version);
  const date = preferUi(p.date, parsed.date);
  const analysisType = p.analysisType === 'constrained' ? 'constrained' : 'free';
  const title = buildReportTitle({ customer, project, product, analysisType, inp });
  const jobName = buildJobName({ project, version, date, inp });
  const reportName = `${reportFileBase(title, version, date) || 'modal_report'}.pptx`;
  const tempDir = String(p.tempDir || '').trim() || defaultTempDir();

  const job = {
    ...base,
    input_inp: slashed(inp),
    work_dir: slashed(workDir),
    modal: {
      ...(base.modal || {}),
      analysis_type: analysisType,
      num_eigen: numEigen,
      retry_num_eigen: numEigen,
      required_modes: Math.min(4, numEigen),
      filter_min_hz: filterMinHz,
      eigen_solver: 'LANCZOS',
    },
    job: {
      ...(base.job || {}),
      name: jobName,
      cpus,
      mp_mode: 'THREADS',
      timeout_minutes: 600,
      abaqus_version: abaqusVersion,
    },
    criterion: {
      ...(base.criterion || {}),
      mode: 1,
      operator: '>=',
      value_hz: targetHz,
    },
    temp_dir: slashed(tempDir),
    report: {
      ...(base.report || {}),
      template: slashed(template),
      output: slashed(path.join(workDir, reportName)),
      title,
      customer,
      product,
      project,
      project_code: project,
      designer: String(p.designer || '').trim(),
      reviewer: String(p.reviewer || '').trim(),
      version,
      analyst: String(p.analyst || '').trim(),
      date: date || 'auto',
    },
  };
  delete job._comment;
  if (job.criterion) delete job.criterion.note;
  if (memGb > 0) job.job.memory_mb = memGb * 1024;

  return {
    ok: true,
    job,
    workDir,
    reportPath: path.join(workDir, reportName),
    jobPath: path.join(workDir, `${safeFileStem(inp)}.job.json`),
  };
}

/** 同名结果处理：ODB 或报告已存在时追加 -r2 / -r3 …（对应 Resolve-OutputConflict 的「另存为新名称」） */
function resolveOutputConflict(job) {
  const workDir = String(job.work_dir || '');
  const repPath = String(job.report.output || '');
  const hits = [];
  if (fs.existsSync(path.join(workDir, `${job.job.name}.odb`))) hits.push(`${job.job.name}.odb`);
  if (repPath && fs.existsSync(repPath)) hits.push(path.basename(repPath));
  if (hits.length === 0) return { renamed: false, hits };
  const repDir = path.dirname(repPath);
  const repBase = path.basename(repPath, path.extname(repPath));
  for (let n = 2; n <= 99; n++) {
    const suffix = `-r${n}`;
    const odbCand = path.join(workDir, `${job.job.name}${suffix}.odb`);
    const repCand = path.join(repDir, `${repBase}${suffix}.pptx`);
    if (fs.existsSync(odbCand) || fs.existsSync(repCand)) continue;
    job.job.name += suffix;
    job.report.output = slashed(repCand);
    return { renamed: true, hits, reportPath: repCand };
  }
  return { renamed: false, hits, full: true };
}

function registerCaeAiIpc({ app, ipcMain, dialog, shell, getWindow }) {
  const root = caeAiRoot(app);
  const guiScript = path.join(root, 'cae_ai_gui.ps1');
  const runnerBat = path.join(root, 'CAE-AI_run.bat');
  const defaultJob = path.join(root, 'job.json');
  const defaultTemplate = path.join(root, TEMPLATE_NAME);

  /** 允许「打开结果目录 / 打开报告」的目录白名单 */
  const workDirs = new Set();
  /**
   * runId → 运行记录：{ child, workDir, jobPath, mode, status, code, logs, startedAt }
   * 记录常驻主进程，页面切走再回来时据此接回状态与日志；结束时保留最近一次供回读。
   */
  const runs = new Map();
  /** 最近一次任务（用于页面重新打开时接回状态与日志） */
  let lastRunId = '';
  /** 单个任务保留的日志上限（字符数），避免长时间求解占满内存 */
  const LOG_LIMIT = 400000;

  const activeRuns = () => [...runs.values()].filter((r) => r.status === 'running');
  const hasActiveRuns = () => activeRuns().length > 0;
  /** 结束所有在跑的 Abaqus 进程树（软件退出时调用） */
  const killAllRuns = () => {
    for (const rec of activeRuns()) {
      try {
        spawn('taskkill', ['/pid', String(rec.child.pid), '/t', '/f'], { windowsHide: true });
      } catch {
        /* 进程可能已结束 */
      }
    }
  };

  const send = (channel, payload) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(channel, payload);
    } catch {
      /* 窗口已关闭，忽略 */
    }
  };

  const showOpen = (options) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    return win && !win.isDestroyed()
      ? dialog.showOpenDialog(win, options)
      : dialog.showOpenDialog(options);
  };

  ipcMain.handle('caeai:info', async () => ({
    root,
    ready: fs.existsSync(guiScript) && fs.existsSync(runnerBat),
    gui: fs.existsSync(guiScript),
    runner: fs.existsSync(runnerBat),
    abaqus: findAbaqus(),
    template: fs.existsSync(defaultTemplate) ? defaultTemplate : '',
  }));

  /** 上次输入：下次启动软件时作为页面默认值 */
  ipcMain.handle('caeai:getPrefs', async () => ({
    ok: true,
    prefs: readPrefs(app.getPath('userData')),
  }));

  ipcMain.handle('caeai:setPrefs', async (_event, prefs) => writePrefs(app.getPath('userData'), prefs));

  /** 选择 INP：支持一次多选（全部加入计算队列），与启动器一致 */
  ipcMain.handle('caeai:pickInp', async () => {
    try {
      const res = await showOpen({
        title: '选择 Abaqus 输入文件（INP，可多选加入计算队列）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Abaqus 输入文件', extensions: ['inp'] }],
      });
      if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
      return {
        ok: true,
        paths: res.filePaths,
        path: res.filePaths[0],
        dir: path.dirname(res.filePaths[0]),
      };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 解析 INP 文件名：客户/项目代号/产品/版本/日期/模态类型，供界面回填报告信息 */
  ipcMain.handle('caeai:parseInpName', async (_event, inpPath) => ({
    ok: true,
    info: parseInpName(String(inpPath || '')),
  }));

  ipcMain.handle('caeai:pickDir', async () => {
    try {
      const res = await showOpen({ title: '选择工作目录（结果与报告输出位置）', properties: ['openDirectory', 'createDirectory'] });
      if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
      return { ok: true, path: res.filePaths[0] };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('caeai:pickTemplate', async () => {
    try {
      const res = await showOpen({
        title: '选择报告模板（PPTX）',
        properties: ['openFile'],
        filters: [{ name: 'PowerPoint 模板', extensions: ['pptx', 'ppt'] }],
      });
      if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
      return { ok: true, path: res.filePaths[0] };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 读取随包 job.json 作为默认值（质量判据、升阶策略等不在界面暴露的参数沿用原文件） */
  const readBaseJob = async () => {
    try {
      return JSON.parse(await fsp.readFile(defaultJob, 'utf8'));
    } catch {
      return {};
    }
  };

  /** 生成 job.json：以随包 job.json 为默认值，覆盖界面填写的输入 / 目录 / 模板 / 计算参数与报告信息 */
  ipcMain.handle('caeai:createJob', async (_event, payload) => {
    try {
      const p = payload || {};
      const built = buildJobObject(await readBaseJob(), p);
      if (!built.ok) return built;
      const { job, workDir } = built;
      let reportPath = built.reportPath;
      const conflict = resolveOutputConflict(job);
      const warnings = [];
      if (conflict.full) {
        return { ok: false, message: '同名文件过多（-r2 ~ -r99 均被占用），请手工清理后再试' };
      }
      if (conflict.renamed) {
        reportPath = conflict.reportPath;
        warnings.push(`同名结果已存在（${conflict.hits.join('、')}），本次作业名改为 ${job.job.name}`);
      }
      await fsp.mkdir(workDir, { recursive: true });
      if (job.temp_dir) await fsp.mkdir(job.temp_dir, { recursive: true });
      await fsp.writeFile(built.jobPath, `${JSON.stringify(job, null, 2)}\n`, 'utf8');
      workDirs.add(path.resolve(workDir));
      return {
        ok: true,
        jobPath: built.jobPath,
        workDir,
        jobName: job.job.name,
        reportPath: slashed(reportPath),
        warning: warnings.join('；'),
      };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /**
   * 模型准备任务：只写最小 job.json（导入 INP + 单元升阶 + 网格质量检查不需要报告模板与报告信息），
   * 与启动器 Invoke-ModelPrepare 写入的字段一致。
   */
  ipcMain.handle('caeai:createPrepareJob', async (_event, payload) => {
    try {
      const p = payload || {};
      const inp = String(p.inp || '');
      const workDir = String(p.workDir || '');
      if (!inp || !fs.existsSync(inp) || !/\.inp$/i.test(inp)) {
        return { ok: false, message: '请选择存在的 INP 文件' };
      }
      if (!workDir || !path.isAbsolute(workDir)) return { ok: false, message: '请选择工作目录' };
      const tempDir = String(p.tempDir || '').trim() || defaultTempDir();
      const abaqusVersion = ['auto', '2023', '2025', '2026'].includes(String(p.abaqusVersion))
        ? String(p.abaqusVersion)
        : 'auto';
      await fsp.mkdir(workDir, { recursive: true });
      await fsp.mkdir(tempDir, { recursive: true });
      const mini = {
        input_inp: slashed(inp),
        work_dir: slashed(workDir),
        temp_dir: slashed(tempDir),
        abaqus_version: abaqusVersion,
      };
      const jobPath = path.join(workDir, `${safeFileStem(inp)}.prepare.json`);
      await fsp.writeFile(jobPath, `${JSON.stringify(mini, null, 2)}\n`, 'utf8');
      workDirs.add(path.resolve(workDir));
      return { ok: true, jobPath, workDir };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /**
   * 仅重出报告：用临时目录 CAE-AI_last_run 里的结果与云图补齐工作目录，
   * 校验结果确实属于当前 INP，再按界面现在的报告信息重建 job.json（不重新求解）。
   */
  ipcMain.handle('caeai:createReportJob', async (_event, payload) => {
    try {
      const p = payload || {};
      let inp = String(p.inp || '');
      let workDir = String(p.workDir || '');
      if (!workDir) {
        if (!inp) return { ok: false, message: '请先选择 INP（用于定位工作目录），或直接填写工作目录' };
        workDir = path.dirname(inp);
      }
      await fsp.mkdir(workDir, { recursive: true });
      const tempDir = String(p.tempDir || '').trim() || defaultTempDir();
      const dbg = path.join(tempDir, 'CAE-AI_last_run');

      // 1) 结果 JSON：优先工作目录，缺了从上次备份补；结果必须属于当前 INP（防张冠李戴）
      const resPath = path.join(workDir, 'abaqus_result.json');
      if (!fs.existsSync(resPath)) {
        const bakPath = path.join(dbg, 'abaqus_result.json');
        if (!fs.existsSync(bakPath)) {
          return { ok: false, message: `工作目录里没有 abaqus_result.json，也没有上次备份，无法重出报告：${workDir}` };
        }
        let bakObj = null;
        try {
          bakObj = JSON.parse(await fsp.readFile(bakPath, 'utf8'));
        } catch {
          return { ok: false, message: '上次备份的求解结果无法解析' };
        }
        if (inp && !sameInp(inp, bakObj.input_inp)) {
          return {
            ok: false,
            message: `上次备份的求解结果属于另一个项目，不能用于当前 INP：\n备份结果：${bakObj.input_inp}\n当前 INP：${inp}\n请先对当前项目执行「开始计算」`,
          };
        }
        await fsp.copyFile(bakPath, resPath);
      }
      let resObj = null;
      try {
        resObj = JSON.parse(await fsp.readFile(resPath, 'utf8'));
      } catch {
        return { ok: false, message: '求解结果 abaqus_result.json 无法解析' };
      }
      if (inp && !sameInp(inp, resObj.input_inp)) {
        return {
          ok: false,
          message: `工作目录里的求解结果属于另一个项目，拒绝重出报告：\n结果来自：${resObj.input_inp}\n当前 INP：${inp}\n请更换工作目录，或先对当前项目执行「开始计算」`,
        };
      }
      if (!inp) inp = String(resObj.input_inp || '');
      const jobName = String(resObj.job_name || '');

      // 2) 云图/拼接图：只补本项目（jobName 前缀）的，避免带进其它项目的图
      if (fs.existsSync(dbg)) {
        for (const name of await fsp.readdir(dbg)) {
          if (!/\.png$/i.test(name)) continue;
          if (jobName && !name.startsWith(jobName)) continue;
          const dst = path.join(workDir, name);
          if (!fs.existsSync(dst)) await fsp.copyFile(path.join(dbg, name), dst);
        }
        const ccBak = path.join(dbg, 'mode_compose.json');
        if (fs.existsSync(ccBak) && !fs.existsSync(path.join(workDir, 'mode_compose.json'))) {
          await fsp.copyFile(ccBak, path.join(workDir, 'mode_compose.json'));
        }
      }

      // 3) 本项目既没有 ODB 也没有云图时先提示，避免出一份只有模板图的报告
      const odbPath = jobName ? path.join(workDir, `${jobName}.odb`) : '';
      let hasPng = false;
      if (jobName) {
        try {
          hasPng = fs.readdirSync(workDir).some((n) => /\.png$/i.test(n) && n.startsWith(jobName));
        } catch {
          hasPng = false;
        }
      }
      if (!(odbPath && fs.existsSync(odbPath)) && !hasPng) {
        return {
          ok: false,
          message: `本项目在工作目录里既没有 ODB，也没有云图，无法仅重出报告：\n${workDir}\n请先执行「开始计算」`,
        };
      }

      // 4) job.json 按界面现在的项目信息重建
      const built = buildJobObject(await readBaseJob(), { ...p, inp, workDir, tempDir });
      if (!built.ok) return built;
      const { job } = built;
      await fsp.writeFile(built.jobPath, `${JSON.stringify(job, null, 2)}\n`, 'utf8');
      workDirs.add(path.resolve(workDir));
      return {
        ok: true,
        jobPath: built.jobPath,
        workDir,
        jobName: job.job.name,
        reportPath: slashed(built.reportPath),
      };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** INP 材料检查：材料清单 + 各单元组材料属性 + 结论（与 Test-InpMaterials 一致） */
  ipcMain.handle('caeai:readMaterials', async (_event, inpPath) => {
    const target = String(inpPath || '');
    if (!target || !fs.existsSync(target)) return { ok: false, message: '请选择存在的 INP 文件' };
    try {
      return { ok: true, ...testInpMaterials(target) };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 确认修改：把表格里改动过的 E / ν / ρ 写回 INP（首次自动备份 .caeai-bak） */
  ipcMain.handle('caeai:writeMaterials', async (_event, payload) => {
    const p = payload || {};
    const target = String(p.inp || '');
    if (!target || !fs.existsSync(target)) return { ok: false, message: '请先选择 INP 文件' };
    const rows = Array.isArray(p.rows) ? p.rows : [];
    if (rows.length === 0) return { ok: true, changed: 0, message: '没有改动' };
    try {
      const res = writeInpMaterials(target, rows);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 读取模型准备结果 prepare_result.json（质量指标与错误单元） */
  ipcMain.handle('caeai:readPrepare', async (_event, workDir) => {
    const file = path.join(String(workDir || ''), 'prepare_result.json');
    if (!fs.existsSync(file)) return { ok: false, message: '未生成 prepare_result.json，请先执行模型准备' };
    try {
      return { ok: true, result: JSON.parse(await fsp.readFile(file, 'utf8')) };
    } catch (err) {
      return { ok: false, message: `模型准备结果读取失败：${(err && err.message) || err}` };
    }
  });

  /** 删除错误单元（负体积/零体积/重复节点/重叠单元）并清理 *ELSET 引用 */
  ipcMain.handle('caeai:removeBadElements', async (_event, payload) => {
    const p = payload || {};
    const target = String(p.inp || '');
    if (!target || !fs.existsSync(target)) return { ok: false, message: '请先选择 INP 文件' };
    const items = Array.isArray(p.items) ? p.items : [];
    if (items.length === 0) return { ok: false, message: '没有可删除的错误单元' };
    try {
      const res = removeInpElements(target, items);
      if (res.error === 'generate') {
        return { ok: false, message: '该模型的单元组使用 *ELSET, GENERATE 定义，无法自动删除，请手动处理' };
      }
      if (!res.removed) {
        return { ok: false, message: '未删除任何单元（INP 可能已被修改，请重新「模型准备」）' };
      }
      return { ok: true, removed: res.removed };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 调用 CAE-AI_run.bat：cmd 起批处理，stdout/stderr 按行回传渲染进程 */
  ipcMain.handle('caeai:run', async (_event, payload) => {
    try {
      const p = payload || {};
      const jobPath = String(p.jobPath || '');
      const mode = String(p.mode || 'solve');
      if (!jobPath || !fs.existsSync(jobPath) || !/\.json$/i.test(jobPath)) {
        return { ok: false, message: '任务文件不存在，请先生成任务' };
      }
      if (!RUN_MODES.has(mode)) return { ok: false, message: '未知执行模式' };
      const abaqusVersion = ['auto', '2023', '2025', '2026'].includes(String(p.abaqusVersion))
        ? String(p.abaqusVersion)
        : 'auto';
      if (!fs.existsSync(runnerBat)) return { ok: false, message: '找不到 CAE-AI_run.bat，请检查安装是否完整' };
      if (jobPath.includes('"')) return { ok: false, message: '任务文件路径包含非法字符' };

      const workDir = path.dirname(jobPath);
      workDirs.add(path.resolve(workDir));
      // 同一工作目录只允许一个任务，避免重复点击或切页后重开导致结果互相覆盖
      if (activeRuns().some((r) => path.resolve(r.workDir) === path.resolve(workDir))) {
        return { ok: false, message: '该工作目录已有任务正在执行，请等待结束或先停止后再启动' };
      }
      const runId = `caeai-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const cmdLine = `call "${runnerBat}" "${jobPath}" ${abaqusVersion} ${mode} nopause`;
      const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        cwd: workDir,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const record = {
        child,
        runId,
        workDir,
        jobPath,
        mode,
        status: 'running',
        code: null,
        logs: '',
        startedAt: new Date().toISOString(),
      };
      runs.set(runId, record);
      lastRunId = runId;
      // 只保留最近一次已结束的记录，避免记录无限累积
      for (const [id, r] of runs) {
        if (id !== runId && r.status !== 'running') runs.delete(id);
      }

      const pushLog = (text) => {
        if (!text) return;
        record.logs = (record.logs + text).slice(-LOG_LIMIT);
        send('caeai:log', { runId, text });
      };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', pushLog);
      child.stderr.on('data', pushLog);
      child.on('error', (err) => {
        pushLog(`[ERROR] 启动 Abaqus 任务失败：${(err && err.message) || err}\n`);
        record.status = 'done';
        record.code = null;
        send('caeai:done', { runId, code: null });
      });
      child.on('close', (code) => {
        record.status = 'done';
        record.code = typeof code === 'number' ? code : null;
        send('caeai:done', { runId, code: record.code });
      });

      pushLog(
        `[INFO] 工作目录：${workDir}\n[INFO] 任务文件：${jobPath}\n[INFO] 执行模式：${mode}\n[INFO] Abaqus 版本：${abaqusVersion}\n\n`,
      );
      return { ok: true, runId, workDir };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 停止任务：批处理会拉起 abaqus 子进程，必须整棵进程树结束 */
  ipcMain.handle('caeai:stop', async (_event, runId) => {
    try {
      const rec = runs.get(String(runId || ''));
      if (!rec || rec.status !== 'running' || !rec.child || !rec.child.pid) {
        return { ok: false, message: '任务已结束' };
      }
      spawn('taskkill', ['/pid', String(rec.child.pid), '/t', '/f'], { windowsHide: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /**
   * 读取最近一次任务状态与日志：页面切走再回来时据此接回，
   * 避免「进程还在算、界面却显示未开始」以及日志丢失。
   */
  ipcMain.handle('caeai:runState', async () => {
    const rec = runs.get(lastRunId);
    if (!rec) return { ok: true, run: null };
    const { child, ...rest } = rec;
    return { ok: true, run: { ...rest, hasProcess: Boolean(child && child.pid) } };
  });

  /** 页面确认已接回（或已展示结果）后清除已结束的记录 */
  ipcMain.handle('caeai:clearRunState', async () => {
    const rec = runs.get(lastRunId);
    if (rec && rec.status === 'running') return { ok: false, message: '任务仍在执行，不能清除' };
    if (lastRunId) runs.delete(lastRunId);
    lastRunId = '';
    return { ok: true };
  });

  /** 打开原工具的图形启动器（完整参数界面由 CAE-AI 自带） */
  ipcMain.handle('caeai:launchGui', async () => {
    try {
      if (!fs.existsSync(guiScript)) return { ok: false, message: '找不到 cae_ai_gui.ps1，请检查安装是否完整' };
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', guiScript],
        { cwd: root, detached: true, stdio: 'ignore', windowsHide: false },
      );
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  /** 打开结果目录或报告文件（仅限本次任务登记过的输出目录） */
  ipcMain.handle('caeai:openOutput', async (_event, target) => {
    try {
      const full = String(target || '');
      if (!full || !fs.existsSync(full)) return { ok: false, message: '路径不存在' };
      const allowed = [...workDirs].some((dir) => isInDir(full, dir));
      if (!allowed) return { ok: false, message: '仅允许打开本次任务的工作目录或其中文件' };
      if (!isDirectory(full) && !fs.statSync(full).isFile()) return { ok: false, message: '路径不可打开' };
      const errorMessage = await shell.openPath(full);
      if (errorMessage) return { ok: false, message: errorMessage };
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) };
    }
  });

  // 供主进程做「关闭软件前确认并结束 Abaqus 任务」
  return { hasActiveRuns, killAllRuns };
}

module.exports = { registerCaeAiIpc };
