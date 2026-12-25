/**
 * 版本开关：同一代码库通过 Vite 构建模式区分四个交付形态。
 * - 科研版：`npm run build`（默认 production 模式）
 * - 标准版：`npm run build:standard`（`vite build --mode standard`）
 * - 材料数据库：`npm run build:material`（`vite build --mode material`）
 * - 材料数据库（标准版）：`npm run build:material-standard`（`vite build --mode material-standard`）
 *   仅保留材料检索，不提供材料数据导入。
 */
export const IS_MATERIAL_STANDARD = import.meta.env.MODE === 'material-standard';
export const IS_STANDARD = import.meta.env.MODE === 'standard' || IS_MATERIAL_STANDARD;
export const IS_MATERIAL = import.meta.env.MODE === 'material' || IS_MATERIAL_STANDARD;

export const EDITION_LABEL = IS_MATERIAL_STANDARD
  ? '材料数据库（标准版）'
  : IS_MATERIAL
    ? '材料数据库'
    : IS_STANDARD
      ? '标准版'
      : '科研版';
