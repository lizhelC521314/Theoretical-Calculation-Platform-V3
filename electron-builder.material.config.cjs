/** 材料数据库版：独立依赖图、专用主进程与白名单打包。 */
const base = require('./electron-builder.config.cjs');
const pkg = require('./package.json');
const materialDependencies = {
  bcryptjs: pkg.dependencies.bcryptjs,
  'parquetjs-lite': pkg.dependencies['parquetjs-lite'],
};

// electron-builder 的生产依赖收集器直接读取锁文件。计算 bcryptjs/parquetjs-lite
// 的传递依赖白名单，其余顶层模块在文件匹配层排除，避免只改元数据仍复制完整 node_modules。
const lock = require('./package-lock.json');
const allowedLockPaths = new Set();
function resolveLockDependency(fromPath, name) {
  const parts = fromPath.split('/');
  for (let i = parts.length; i >= 0; i -= 1) {
    const prefix = parts.slice(0, i).join('/');
    const candidate = `${prefix ? `${prefix}/` : ''}node_modules/${name}`;
    if (lock.packages[candidate]) return candidate;
  }
  throw new Error(`锁文件缺少依赖：${fromPath} -> ${name}`);
}
function includeDependency(lockPath) {
  if (allowedLockPaths.has(lockPath)) return;
  allowedLockPaths.add(lockPath);
  const dependencies = lock.packages[lockPath]?.dependencies || {};
  for (const name of Object.keys(dependencies)) {
    includeDependency(resolveLockDependency(lockPath, name));
  }
}
for (const name of Object.keys(materialDependencies)) includeDependency(`node_modules/${name}`);
const allowedTopLevelGroups = new Set(
  [...allowedLockPaths].map((p) => p.split('/')[1].startsWith('@') ? p.split('/').slice(1, 3).join('/') : p.split('/')[1]),
);
const excludedTopLevelGroups = new Set();
for (const lockPath of Object.keys(lock.packages)) {
  if (!/^node_modules\/[^/]+/.test(lockPath) || allowedLockPaths.has(lockPath)) continue;
  const rest = lockPath.slice('node_modules/'.length);
  const group = rest.startsWith('@') ? rest.split('/').slice(0, 2).join('/') : rest.split('/')[0];
  if (!allowedTopLevelGroups.has(group)) excludedTopLevelGroups.add(group);
}
const dependencyExcludes = [...excludedTopLevelGroups].flatMap((name) => [
  `!node_modules/${name}`,
  `!node_modules/${name}/**/*`,
]);

module.exports = {
  ...base,
  appId: 'com.ctr.material-db',
  productName: '材料数据库',
  artifactName: '材料数据库 Setup ${version}.${ext}',
  directories: {
    ...base.directories,
    output: 'release-material',
  },
  // 不得回退到 electron/**/*：完整主进程和其他业务实现不属于材料版。
  files: [
    'dist/**/*',
    'electron/material/**/*',
    {
      from: 'electron',
      to: 'electron',
      filter: ['loginRemember.cjs', 'feedbackStore.cjs', 'materialParquet.cjs'],
    },
    'package.json',
    ...dependencyExcludes,
  ],
  // 材料版不包含 CAE_AI：随包功能脚本（Abaqus 自动计算）只随科研版、标准版分发
  extraResources: [],
  extraMetadata: {
    main: 'electron/material/main.cjs',
    ctrEdition: 'material',
    dependencies: { ...materialDependencies },
  },
  beforePack: async ({ packager }) => {
    // 写最终 package.json 时 extraMetadata 采用深合并；null 才能替换而非合并根依赖清单。
    packager.config.extraMetadata.dependencies = null;
  },
  asarUnpack: [],
  win: {
    ...base.win,
    target: [{ target: 'msi', arch: ['x64'] }],
  },
  nsis: {
    ...base.nsis,
    shortcutName: '材料数据库',
  },
  msi: {
    ...base.msi,
    shortcutName: '材料数据库',
  },
  publish: null,
};
