/** BESTE 报价系统打包配置：Windows NSIS 安装包，完全离线使用 */
module.exports = {
  appId: 'com.beste.quotation',
  productName: 'BESTE报价系统',
  copyright: '© 2026 BESTE',
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  artifactName: 'BESTE报价系统 Setup ${version}.${ext}',
  files: ['dist/**/*', 'electron/**/*', 'package.json'],
  asar: true,
  /** 直接复用 npm 已下载的 Electron 运行时，避免离线打包时再次联网下载 */
  electronDist: 'node_modules/electron/dist',
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.ico',
    // 由 electron/setExeResources.cjs 在打包后写入产品名/版本/图标，避免 winCodeSign 解压失败
    signAndEditExecutable: false,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'BESTE报价系统',
    installerLanguages: ['zh_CN'],
    language: '2052',
  },
  publish: null,
};
