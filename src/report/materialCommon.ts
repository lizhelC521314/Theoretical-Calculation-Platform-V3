import dataPaths from '../../electron/material/dataPaths.json';
import { IS_MATERIAL, IS_STANDARD } from '../edition';

/** 材料库唯一数据目录；完整版沿用科研/标准版既有地址。 */
export const UNC_MATERIAL_LIB = IS_STANDARD || IS_MATERIAL
  ? dataPaths.standardMaterialRoot
  : dataPaths.researchMaterialRoot;

/** 文件名清洗：去掉 Windows 非法字符。 */
export function cleanFileName(value: string): string {
  return (value || '').replace(/[\\/:*?"<>|]/g, '').trim() || '未命名';
}
