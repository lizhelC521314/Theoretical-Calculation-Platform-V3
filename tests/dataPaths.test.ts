import { describe, expect, it } from 'vitest';
import dataPaths from '../electron/dataPaths.json';
import { IS_STANDARD } from '../src/edition';
import {
  AI_TRAIN_CORE,
  KBE_DESIGN,
  KBE_FMEA,
  KBE_ROOT,
  KBE_THEORY,
  KBE_TRAINING,
  UNC_CAE_LIB,
  UNC_CALC_LIB,
  UNC_MATERIAL_LIB,
  UNC_ROOT,
  UNC_TEST_LIB,
  UNC_TRUSTED,
} from '../src/report/db';

const STANDARD_ROOTS = {
  productRoot: '\\\\10.1.1.245\\Product Database',
  materialRoot: '\\\\10.1.1.245\\materials library',
  kbeRoot: '\\\\10.1.1.245\\Knowledge & Experience Base',
  aiTrainCore: '\\\\10.1.1.245\\ai\\TrainCore',
};

const RESEARCH_ROOTS = {
  productRoot: '\\\\10.1.1.245\\Product Database',
  materialRoot: '\\\\10.1.1.245\\materials library',
  kbeRoot: '\\\\10.1.1.245\\Knowledge & Experience Base',
  aiTrainCore: '\\\\10.1.1.245\\ai\\TrainCore',
};

describe('双版本数据路径配置', () => {
  it('标准版四个根地址与原 UNC 地址完全一致', () => {
    expect(dataPaths.standard).toEqual(STANDARD_ROOTS);
    expect(Object.values(dataPaths.standard).every((dir) => !dir.includes('D:\\CTR-code'))).toBe(true);
  });

  it('科研版四个根地址与共享盘地址完全一致（按《公司软件数据存放和备份地址》统一引用）', () => {
    expect(dataPaths.research).toEqual(RESEARCH_ROOTS);
    expect(Object.values(dataPaths.research).every((dir) => dir.startsWith('\\\\10.1.1.245\\'))).toBe(true);
    expect(Object.values(dataPaths.research).every((dir) => !dir.includes('D:\\CTR-code'))).toBe(true);
  });

  it('渲染层根路径与当前构建版本一致', () => {
    const expected = IS_STANDARD ? STANDARD_ROOTS : RESEARCH_ROOTS;
    expect(UNC_ROOT).toBe(expected.productRoot);
    expect(UNC_MATERIAL_LIB).toBe(expected.materialRoot);
    expect(KBE_ROOT).toBe(expected.kbeRoot);
    expect(AI_TRAIN_CORE).toBe(expected.aiTrainCore);
  });

  it('各业务子库均由当前版本根目录派生', () => {
    const expected = IS_STANDARD ? STANDARD_ROOTS : RESEARCH_ROOTS;
    const actual = [
      UNC_CALC_LIB,
      UNC_TEST_LIB,
      UNC_TRUSTED,
      UNC_CAE_LIB,
      KBE_THEORY,
      KBE_DESIGN,
      KBE_FMEA,
      KBE_TRAINING,
    ];
    expect(actual).toEqual([
      `${expected.productRoot}\\Theoretical Calculation Library`,
      `${expected.productRoot}\\Experimental Test Database`,
      `${expected.productRoot}\\Trusted Data Asset Library`,
      `${expected.productRoot}\\Virtual Verification Library`,
      `${expected.kbeRoot}\\Theoretical Knowledge Base`,
      `${expected.kbeRoot}\\Product Design Library`,
      `${expected.kbeRoot}\\FMEA Library`,
      `${expected.kbeRoot}\\Training`,
    ]);

    const allActivePaths = [...Object.values(expected), ...actual];
    expect(allActivePaths.every((dir) => dir.startsWith('\\\\10.1.1.245\\'))).toBe(true);
    expect(allActivePaths.every((dir) => !dir.includes('D:\\CTR-code'))).toBe(true);
  });
});
