/**
 * 界面显示完整性审计（布局回归闸门）
 *
 * 背景：页面内容超出可视区却没有任何滚动所有者时，用户会看到「内容被裁掉、又没有滚动条」。
 * 本脚本用真实浏览器逐页检查 4 种常见分辨率，断言每个页面满足「单一滚动所有者」：
 *   1. 页面内容不得依赖最外层 .content 滚动（工具条必须留在滚动区之外）；
 *   2. 任何纵向溢出（scrollHeight > clientHeight）的容器，自身或最近祖先必须是可滚动容器；
 *   3. 宽表/图片等横向溢出必须落在横向滚动容器内，不得直接裁切。
 *
 * 用法：npm run test:layout
 * 依赖：本机 Chrome 或 Edge；脚本自行在 5201 端口启动 vite，结束后关闭。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5201;
const BASE_URL = `http://127.0.0.1:${PORT}`;

/** 审计分辨率：小屏笔记本 → 主流 → 大屏 */
const VIEWPORTS = [
  { width: 1024, height: 640 },
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
];

/** 逐页导航路径（点击左侧导航文本，末项为叶子） */
const PAGES = [
  { name: '工作台', path: ['工作台'] },
  { name: '项目管理', path: ['项目管理'] },
  { name: '公式库', path: ['产品理论设计', '公式库'] },
  { name: '计算记录', path: ['产品理论设计', '计算记录'] },
  { name: '项目校核包', path: ['产品理论设计', '项目校核包'] },
  { name: '试验报告导入', path: ['产品验证', '试验报告', '试验报告导入'] },
  { name: '试验报告检索', path: ['产品验证', '试验报告', '试验报告检索'] },
  { name: '数据入库与校准', path: ['产品验证', '试验报告', '数据入库与校准'] },
  { name: 'CAE报告导入', path: ['产品验证', '虚拟验证', 'CAE报告导入'] },
  { name: 'CAE报告检索', path: ['产品验证', '虚拟验证', 'CAE报告检索'] },
  { name: '产品数据库', path: ['产品数据库'] },
  { name: '材料数据导入', path: ['材料库', '材料数据导入'] },
  { name: '材料检索', path: ['材料库', '材料检索'] },
  { name: '知识理论导入', path: ['知识经验库', '知识理论', '知识理论导入'] },
  { name: '知识理论检索', path: ['知识经验库', '知识理论', '知识理论检索'] },
  { name: '产品定义库', path: ['知识经验库', '知识理论', '产品定义库'] },
  { name: '标准资料导入', path: ['知识经验库', '标准&规范', '标准资料导入'] },
  { name: '标准资料检索', path: ['知识经验库', '标准&规范', '标准资料检索'] },
  { name: '指南导入', path: ['知识经验库', '设计指南', '指南导入'] },
  { name: '指南检索', path: ['知识经验库', '设计指南', '指南检索'] },
  { name: '经验导入', path: ['知识经验库', '经验教训', '经验导入'] },
  { name: '经验检索', path: ['知识经验库', '经验教训', '经验检索'] },
  { name: '论文专利导入', path: ['知识经验库', '论文/专利', '论文专利导入'] },
  { name: '论文专利检索', path: ['知识经验库', '论文/专利', '论文专利检索'] },
  { name: 'FMEA 导入', path: ['知识经验库', 'FMEA库', 'FMEA 导入'] },
  { name: 'FMEA 检索', path: ['知识经验库', 'FMEA库', 'FMEA 检索'] },
  { name: '培训资料导入', path: ['知识经验库', '培训', '培训资料导入'] },
  { name: '培训资料检索', path: ['知识经验库', '培训', '培训资料检索'] },
  { name: '公式优化', path: ['AI', '公式优化'] },
  { name: 'CAE_AI abaqus', path: ['AI', 'CAE_AI', 'abaqus'] },
  { name: '设置', path: ['设置'] },
  { name: '意见反馈', path: ['意见反馈'] },
];

const BROWSER_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

function findBrowser() {
  return BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
}

function startVite() {
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  return spawn(process.execPath, [viteBin, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
}

async function waitForServer(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE_URL);
      if (res.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`开发服务未在 ${timeoutMs}ms 内就绪：${BASE_URL}`);
}

/** 左侧导航按钮的精确定位：去掉图标与箭头后文本完全相等 */
async function findNavButton(page, label) {
  const handle = await page.evaluateHandle((lbl) => {
    const buttons = Array.from(document.querySelectorAll('.sidebar button'));
    return (
      buttons.find((b) => {
        const clone = b.cloneNode(true);
        clone.querySelectorAll('.nav-icon, .nav-chev').forEach((n) => n.remove());
        return clone.textContent.trim() === lbl && b.offsetParent !== null;
      }) || null
    );
  }, label);
  const el = handle.asElement();
  return el;
}

async function clickNav(page, label, isGroup) {
  const el = await findNavButton(page, label);
  if (!el) throw new Error(`导航按钮未找到：${label}`);
  if (isGroup) {
    const open = await el.evaluate((b) => !!b.querySelector('.nav-chev.open'));
    if (!open) await el.click();
  } else {
    await el.click();
  }
  await new Promise((r) => setTimeout(r, 120));
}

async function gotoPage(page, recipe) {
  for (let i = 0; i < recipe.path.length; i++) {
    const isGroup = i < recipe.path.length - 1;
    await clickNav(page, recipe.path[i], isGroup);
  }
  // 等待懒加载完成与首屏布局稳定
  await page
    .waitForFunction(() => !document.querySelector('.suspense-loading, .page-loading'), { timeout: 10000 })
    .catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
}

/**
 * 页面内检查：返回 { contentScrolls, clipped: [...], overflowX: [...] }
 * 判定口径与《界面显示完整性规范》一致：溢出内容必须有可滚动祖先。
 */
async function auditPage(page) {
  return page.evaluate(() => {
    const clipIssues = [];
    const xIssues = [];
    const labelOf = (el) => {
      const cls = String(el.className || '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .join('.');
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
    };
    const scrollableY = (el) => {
      const oy = getComputedStyle(el).overflowY;
      return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
    };
    /** 最近的可滚动祖先（含自身） */
    const hasScrollableAncestor = (el, axis) => {
      let cur = el;
      while (cur && cur !== document.body) {
        const cs = getComputedStyle(cur);
        const v = axis === 'y' ? cs.overflowY : cs.overflowX;
        if (v === 'auto' || v === 'scroll' || v === 'overlay') return true;
        cur = cur.parentElement;
      }
      return false;
    };
    const content = document.querySelector('.content');
    const contentScrolls = !!content && content.scrollHeight > content.clientHeight + 4;
    const contentScrollsX = !!content && content.scrollWidth > content.clientWidth + 4;
    /** 溢出贡献者：自身溢出但没有自己滚动，用于定位外层滚动是谁撑出来的 */
    const overflowing = [];

    const all = Array.from(document.querySelectorAll('.content *'));
    for (const el of all) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;

      // 纵向：自身内容溢出且自身与祖先都不可滚动 → 内容不可达
      if (el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 8) {
        const ownScrollable = scrollableY(el);
        const ellipsis = cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap';
        if (!ownScrollable && !ellipsis && !hasScrollableAncestor(el, 'y')) {
          clipIssues.push({
            el: labelOf(el),
            overflow: el.scrollHeight - el.clientHeight,
            height: el.clientHeight,
          });
        }
        if (!ownScrollable && !ellipsis && overflowing.length < 40) {
          overflowing.push({ el: labelOf(el), delta: el.scrollHeight - el.clientHeight });
        }
      }

      // 横向：只关注表格/画布等实体内容被 overflow:hidden 直接裁掉
      if (el.scrollWidth > el.clientWidth + 8 && el.clientWidth > 8) {
        const ox = cs.overflowX;
        const clipsX = ox === 'hidden' || ox === 'clip';
        const hasHardChild = !!el.querySelector('table, img, canvas, svg, input, select');
        if (clipsX && hasHardChild && !hasScrollableAncestor(el, 'x')) {
          xIssues.push({ el: labelOf(el), overflow: el.scrollWidth - el.clientWidth, width: el.clientWidth });
        }
      }
    }
    return {
      contentScrolls,
      contentScrollsX,
      contentDelta: content ? content.scrollHeight - content.clientHeight : 0,
      contentDeltaX: content ? content.scrollWidth - content.clientWidth : 0,
      clipIssues: clipIssues.slice(0, 6),
      xIssues: xIssues.slice(0, 6),
      overflowing: overflowing.sort((a, b) => b.delta - a.delta).slice(0, 4),
    };
  });
}

async function auditAtViewport(page, recipe, viewport) {
  await page.setViewport(viewport);
  await new Promise((r) => setTimeout(r, 220));
  const res = await auditPage(page);
  const problems = [];
  if (res.contentScrolls) {
    const who = res.overflowing.map((o) => `${o.el}+${o.delta}px`).join('、');
    problems.push(
      `页面依赖最外层 .content 滚动（缺少 .page-a/.page-b 骨架，溢出 ${res.contentDelta}px${who ? `，来源：${who}` : ''}）`,
    );
  }
  if (res.contentScrollsX) {
    problems.push(`页面出现横向滚动（宽表/长内容未包横向滚动容器，溢出 ${res.contentDeltaX}px）`);
  }
  for (const item of res.clipIssues) {
    problems.push(`内容被裁切且不可滚动：${item.el}（超出 ${item.overflow}px，容器高 ${item.height}px）`);
  }
  for (const item of res.xIssues) {
    problems.push(`横向内容被裁切：${item.el}（超出 ${item.overflow}px）`);
  }
  return problems;
}

(async () => {
  const executablePath = findBrowser();
  if (!executablePath) throw new Error('未找到 Chrome 或 Edge，无法执行布局审计');

  const vite = startVite();
  let browser;
  const failures = [];
  const shotsDir = path.join(os.tmpdir(), 'ctr-layout-audit');

  try {
    await waitForServer(30000);
    browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport(VIEWPORTS[0]);
    await page.goto(BASE_URL, { waitUntil: 'networkidle0', timeout: 30000 });

    await page.waitForSelector('input[placeholder="用户名"]', { timeout: 15000 });
    await page.type('input[placeholder="用户名"]', 'demo');
    await page.type('input[placeholder="密码"]', '123456');
    await page.click('button.btn-primary');
    await page.waitForSelector('.app-shell', { timeout: 15000 });

    for (const recipe of PAGES) {
      try {
        await gotoPage(page, recipe);
      } catch (error) {
        failures.push(`${recipe.name}：导航失败 — ${error.message}`);
        continue;
      }
      for (const viewport of VIEWPORTS) {
        const problems = await auditAtViewport(page, recipe, viewport);
        for (const p of problems) failures.push(`${recipe.name} @ ${viewport.width}×${viewport.height}：${p}`);
      }
    }

    if (failures.length) {
      fs.mkdirSync(shotsDir, { recursive: true });
      await page.setViewport(VIEWPORTS[0]);
      await page.screenshot({ path: path.join(shotsDir, 'last-failure.png') });
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    try {
      vite.kill();
    } catch {
      /* 已退出 */
    }
  }

  if (failures.length) {
    console.error(`布局审计失败：共 ${failures.length} 项`);
    for (const f of failures) console.error(` - ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log(`布局审计通过：${PAGES.length} 个页面 × ${VIEWPORTS.length} 种分辨率，均满足「单一滚动所有者」。`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
