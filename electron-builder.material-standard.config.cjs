/** 材料数据库（标准版）：沿用材料版物理精简白名单，仅切换只读版本行为。 */
const material = require('./electron-builder.material.config.cjs');

module.exports = {
  ...material,
  appId: 'com.ctr.material-db.standard',
  productName: '材料数据库（标准版）',
  artifactName: '材料数据库（标准版） Setup ${version}.${ext}',
  directories: {
    ...material.directories,
    output: 'release-material-standard',
  },
  extraMetadata: {
    ...material.extraMetadata,
    ctrEdition: 'material-standard',
  },
  nsis: {
    ...material.nsis,
    shortcutName: '材料数据库（标准版）',
  },
  msi: {
    ...material.msi,
    shortcutName: '材料数据库（标准版）',
  },
};
