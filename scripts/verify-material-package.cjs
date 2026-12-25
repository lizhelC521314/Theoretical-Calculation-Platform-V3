const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const root = path.resolve(__dirname, '..');
const requested = process.argv.slice(2);
const targets = requested.length
  ? requested.map((dir) => ({
      dir: path.resolve(root, dir),
      edition: path.basename(dir).includes('standard') ? 'material-standard' : 'material',
    }))
  : [
      { dir: path.join(root, 'release-material'), edition: 'material' },
      { dir: path.join(root, 'release-material-standard'), edition: 'material-standard' },
    ];

const REQUIRED_FILES = [
  'dist/material.html',
  'electron/material/main.cjs',
  'electron/material/preload.cjs',
  'electron/material/authStore.cjs',
  'electron/material/dataPaths.json',
  'electron/loginRemember.cjs',
  'electron/feedbackStore.cjs',
  'electron/materialParquet.cjs',
  'package.json',
];

const FORBIDDEN_FILES = [
  'dist/index.html',
  'electron/main.cjs',
  'electron/preload.cjs',
  'electron/store.cjs',
  'electron/license.cjs',
  'electron/fmeaParquet.cjs',
  'electron/fileEncryption.cjs',
  'electron/approvalServer.cjs',
  'electron/approvalClient.cjs',
  // 材料版不提供 CAE_AI（Abaqus 自动计算与出报告）
  'electron/caeAi.cjs',
];

const FORBIDDEN_PAGE_RE = /(?:CalculatorPage|AiOptimizePage|CaeAiAbaqusPage|HomePage|ProjectsPage|ProjectCheckPage|HistoryPage|TestReportsPage|TestsSearchPage|CaeReportsPage|CaeSearchPage|KbeDocPage|FmeaImportPage|FmeaSearchPage|TrainingImportPage|TrainingSearchPage|TheoryImportPage|TheorySearchPage|ProductLibraryPage|DatabasePage|SettingsPage|LibraryPage)-/;
const FORBIDDEN_PACKAGE_RE = /node_modules\/(?:pdfjs-dist|exceljs|docx|pptxgenjs|mammoth|echarts|xlsx|@napi-rs)(?:\/|$)/;
const FORBIDDEN_SOURCE_RE = /(?:ALL_FORMULAS|getFormula\(|acoustics\.|multiCavitySilencer|CalculatorPage|AiOptimizePage|ProjectCheckPage|TestReportsPage|CaeReportsPage|KbeDocPage|FmeaSearchPage|TrainingImportPage|公式与计算内核|Knowledge & Experience Base)/;

const IPC_CHANNELS = [
  'auth:remembered',
  'auth:register',
  'auth:login',
  'db:list',
  'db:readText',
  'db:delete',
  'db:ping',
  'material:write',
  'export:save',
  'feedback:list',
  'feedback:get',
  'feedback:create',
  'feedback:update',
  'feedback:previewAttachment',
  'app:openPath',
  'app:closeReply',
].sort();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function normalize(file) {
  return file.replace(/^[/\\]/, '').replace(/\\/g, '/');
}

function verifyTarget({ dir, edition }) {
  const archive = path.join(dir, 'win-unpacked', 'resources', 'app.asar');
  assert(fs.existsSync(archive), `缺少 ${archive}`);
  const files = asar.listPackage(archive).map(normalize);
  const fileSet = new Set(files);
  const read = (file) => asar.extractFile(archive, file.split('/').join(path.sep)).toString('utf8');

  for (const file of REQUIRED_FILES) assert(fileSet.has(file), `${edition} 缺少 ${file}`);
  for (const file of FORBIDDEN_FILES) assert(!fileSet.has(file), `${edition} 仍包含 ${file}`);
  for (const file of files) {
    assert(!/(?:^|\/)src\/(?:domains|formula)\//.test(file), `${edition} 包含公式源码 ${file}`);
    assert(!FORBIDDEN_PAGE_RE.test(file), `${edition} 包含无关页面 ${file}`);
    assert(!FORBIDDEN_PACKAGE_RE.test(file), `${edition} 包含无关运行依赖 ${file}`);
  }

  const pkg = JSON.parse(read('package.json'));
  assert(pkg.main === 'electron/material/main.cjs', `${edition} main 指向错误：${pkg.main}`);
  assert(pkg.ctrEdition === edition, `${edition} 版本标记错误：${pkg.ctrEdition}`);
  assert(pkg.dependencies == null, `${edition} 最终清单仍声明无关依赖`);
  for (const file of ['node_modules/bcryptjs/package.json', 'node_modules/parquetjs-lite/package.json']) {
    assert(fileSet.has(file), `${edition} 缺少必要运行依赖 ${file}`);
  }

  const main = read('electron/material/main.cjs');
  const preload = read('electron/material/preload.cjs');
  const collectChannels = (source, method) => {
    const re = new RegExp(`ipc${method}\\.(?:handle|invoke)\\(['\"]([^'\"]+)['\"]`, 'g');
    return [...source.matchAll(re)].map((m) => m[1]).sort();
  };
  const expected = JSON.stringify(IPC_CHANNELS);
  assert(JSON.stringify(collectChannels(main, 'Main')) === expected, `${edition} 主进程 IPC 不是白名单`);
  assert(JSON.stringify(collectChannels(preload, 'Renderer')) === expected, `${edition} preload IPC 不是白名单`);

  // 材料版不随包分发 CAE_AI 功能脚本
  assert(
    !fs.existsSync(path.join(dir, 'win-unpacked', 'resources', 'CAE_AI')),
    `${edition} 仍包含 CAE_AI 功能脚本目录`,
  );

  const materialPaths = JSON.parse(read('electron/material/dataPaths.json'));
  const originalPaths = JSON.parse(fs.readFileSync(path.join(root, 'electron', 'dataPaths.json'), 'utf8'));
  // 科研版与标准版已统一到共享盘地址（V2.0.2），材料版仍保留本地科研材料目录，故不再与科研版比对
  assert(materialPaths.standardMaterialRoot === originalPaths.standard.materialRoot, '共享材料地址发生变化');
  assert(materialPaths.feedbackRoot === originalPaths.feedback.root, '反馈地址发生变化');

  const jsFiles = files.filter((file) => /^dist\/.*\.(?:js|html)$/.test(file) || /^electron\/.*\.cjs$/.test(file));
  let compiled = '';
  for (const file of jsFiles) {
    const text = read(file);
    assert(!FORBIDDEN_SOURCE_RE.test(text), `${edition} 在 ${file} 中检测到公式或无关业务特征`);
    if (file.startsWith('dist/')) compiled += `\n${text}`;
  }
  for (const text of ['材料检索', '材料数据导入', '意见反馈', '记住密码']) {
    assert(compiled.includes(text), `${edition} 缺少必要功能内容：${text}`);
  }

  console.log(`OK ${edition}: ${files.length} entries, ${jsFiles.length} scanned files, IPC ${IPC_CHANNELS.length} channels`);
}

let failed = false;
for (const target of targets) {
  try {
    verifyTarget(target);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${target.edition}: ${error.message}`);
  }
}
if (failed) process.exit(1);
