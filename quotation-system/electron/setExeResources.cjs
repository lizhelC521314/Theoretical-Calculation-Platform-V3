/**
 * 打包后写入 exe 的产品名、版本与 LOGO 图标。
 *
 * electron-builder 的该步骤依赖 winCodeSign（内含 macOS 符号链接，普通权限解压失败），
 * 因此打包时关闭 signAndEditExecutable，改用随仓库提供的 rcedit 完成资源写入。
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const exePath = path.join(root, 'release', 'win-unpacked', `${pkg.productName}.exe`);
const rcedit = path.join(root, 'build', 'tools', 'rcedit-x64.exe');
const icon = path.join(root, 'build', 'icon.ico');

if (!fs.existsSync(exePath)) {
  console.error(`未找到打包后的应用：${exePath}`);
  process.exit(1);
}
if (!fs.existsSync(rcedit)) {
  console.error('缺少 build/tools/rcedit-x64.exe，无法写入 exe 资源');
  process.exit(1);
}

const version = `${pkg.version}.0`;
const args = [
  exePath,
  '--set-icon',
  icon,
  '--set-file-version',
  version,
  '--set-product-version',
  version,
  '--set-version-string',
  'ProductName',
  pkg.productName,
  '--set-version-string',
  'FileDescription',
  `${pkg.productName}`,
  '--set-version-string',
  'CompanyName',
  pkg.author || 'BESTE',
  '--set-version-string',
  'LegalCopyright',
  '© 2026 BESTE',
  '--set-version-string',
  'OriginalFilename',
  `${pkg.productName}.exe`,
];

const res = spawnSync(rcedit, args, { encoding: 'utf8' });
if (res.status !== 0) {
  console.error('写入 exe 资源失败：', res.stdout, res.stderr);
  process.exit(res.status || 1);
}
console.log(`已写入应用名称 / 版本 / LOGO：${path.basename(exePath)}`);
