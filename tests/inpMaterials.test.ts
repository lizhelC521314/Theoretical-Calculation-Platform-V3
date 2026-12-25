import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { testInpMaterials, writeInpMaterials, removeInpElements } = require('../electron/inpMaterials.cjs');
const { buildJobName } = require('../electron/caeAiInpName.cjs');

let dir = '';

const write = (name: string, text: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, 'utf8');
  return file;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caeai-inp-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('CAE_AI：INP 材料检查（与 Test-InpMaterials 一致）', () => {
  it('识别材料、截面与缺失的密度', () => {
    const file = write(
      'a.inp',
      [
        '*HEADING',
        'test',
        '*MATERIAL, NAME=STEEL',
        '*ELASTIC',
        '210000, 0.3',
        '*DENSITY',
        '7.85e-9,',
        '*MATERIAL, NAME=FOAM',
        '*ELASTIC',
        '10, 0.4',
        '*SOLID SECTION, ELSET=PART-1-1, MATERIAL=STEEL',
        '*SOLID SECTION, ELSET=PART-2-1, MATERIAL=FOAM',
        '',
      ].join('\n'),
    );
    const res = testInpMaterials(file);
    expect(res.materials).toHaveLength(2);
    // 材料按名称排序，与 PowerShell Sort-Object 一致
    expect(res.materials[0]).toMatchObject({ name: 'FOAM', density: false, stiff: true });
    expect(res.materials[1]).toMatchObject({ name: 'STEEL', e: 210000, nu: 0.3, density: true });
    // FOAM 缺 *DENSITY：1 个错误；两个单元组均未在 *ELSET/*ELEMENT 中定义：2 个警告
    expect(res.errors).toBe(1);
    expect(res.warns).toBe(2);
    expect(res.detail).toContain('[错误] SOLID SECTION（第 12 行） 单元组 PART-2-1 材料 FOAM：缺 *DENSITY');
  });

  it('未找到截面定义时报错', () => {
    const file = write('b.inp', '*MATERIAL, NAME=A\n*ELASTIC\n1, 0.3\n*DENSITY\n1,\n');
    const res = testInpMaterials(file);
    expect(res.errors).toBe(1);
    expect(res.detail).toContain('未找到 *SOLID SECTION');
  });
});

describe('CAE_AI：材料参数写回 INP（与 Set-InpMaterials 一致）', () => {
  it('改已有 *ELASTIC 数据行并回读校验', () => {
    const file = write(
      'c.inp',
      '*MATERIAL, NAME=STEEL\n*ELASTIC\n210000, 0.3\n*DENSITY\n7.85e-9,\n*SOLID SECTION, ELSET=P1, MATERIAL=STEEL\n',
    );
    const res = writeInpMaterials(file, [{ name: 'STEEL', eText: '70000', nuText: '0.33', rhoText: '' }]);
    expect(res.changed).toBe(1);
    expect(res.mismatches).toHaveLength(0);
    expect(fs.existsSync(`${file}.caeai-bak`)).toBe(true);
    const again = testInpMaterials(file);
    expect(again.materials[0]).toMatchObject({ e: 70000, nu: 0.33 });
    expect(fs.readFileSync(file, 'utf8')).toContain('70000, 0.33');
  });

  it('缺 *DENSITY 时在该材料末尾补关键字', () => {
    const file = write(
      'd.inp',
      '*MATERIAL, NAME=FOAM\n*ELASTIC\n10, 0.4\n*SOLID SECTION, ELSET=P2, MATERIAL=FOAM\n',
    );
    const res = writeInpMaterials(file, [{ name: 'FOAM', eText: '', nuText: '', rhoText: '1.2e-9' }]);
    expect(res.changed).toBe(1);
    const again = testInpMaterials(file);
    expect(again.materials[0]).toMatchObject({ density: true, rho: 1.2e-9 });
    expect(again.errors).toBe(0);
  });

  it('GBK 编码 INP：只改数字行，中文材料名保持原字节', () => {
    const gbkModel = Buffer.from([0xc4, 0xa3, 0xd0, 0xcd]); // “模型”的 GBK 字节
    const file = path.join(dir, 'e.inp');
    fs.writeFileSync(
      file,
      Buffer.concat([
        Buffer.from('*MATERIAL, NAME=', 'ascii'),
        gbkModel,
        Buffer.from('\n*ELASTIC\n210000, 0.3\n*DENSITY\n7.85e-9,\n*SOLID SECTION, ELSET=P1, MATERIAL=', 'ascii'),
        gbkModel,
        Buffer.from('\n', 'ascii'),
      ]),
    );
    const before = testInpMaterials(file);
    expect(before.materials[0]).toMatchObject({ name: '模型', e: 210000 });
    writeInpMaterials(file, [{ name: '模型', eText: '70000', nuText: '', rhoText: '' }]);
    const raw = fs.readFileSync(file);
    // 两处中文材料名仍是原始 GBK 字节
    let hits = 0;
    for (let i = 0; i + 4 <= raw.length; i++) {
      if (raw.subarray(i, i + 4).equals(gbkModel)) hits++;
    }
    expect(hits).toBe(2);
    const after = testInpMaterials(file);
    expect(after.materials[0]).toMatchObject({ name: '模型', e: 70000, nu: 0.3 });
  });
});

describe('CAE_AI：删除错误单元（与 Remove-InpElements 一致）', () => {
  it('删除单元行并清理 *ELSET 引用', () => {
    const file = write(
      'f.inp',
      ['*ELEMENT, TYPE=C3D4, ELSET=P1', '1, 1, 2, 3, 4', '2, 1, 2, 3, 5', '*ELSET, ELSET=P1', '1, 2', ''].join('\n'),
    );
    const res = removeInpElements(file, [{ part: 'P1', label: 1, types: ['zero_volume'] }]);
    expect(res.removed).toBe(1);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('1, 1, 2, 3, 4');
    expect(text).toContain('2, 1, 2, 3, 5');
    expect(text).toContain('*ELSET, ELSET=P1\n 2');
  });

  it('*ELSET, GENERATE 覆盖待删单元时拒绝执行', () => {
    const file = write('g.inp', '*ELSET, ELSET=P1, GENERATE\n1, 5, 1\n*ELEMENT, TYPE=C3D4\n3, 1, 2, 3, 4\n');
    const res = removeInpElements(file, [{ part: 'P1', label: 3, types: [] }]);
    expect(res.error).toBe('generate');
  });
});

describe('CAE_AI：作业名规则（与 Build-Job 一致）', () => {
  it('项目代号-版本-日期，纯 ASCII（版本号里的点转下划线，Abaqus 作业名不放点号）', () => {
    expect(buildJobName({ project: 'B08', version: 'V1.0', date: '2026-12-22', inp: 'x.inp' })).toBe(
      'B08-V1_0-2026-12-22',
    );
  });

  it('中文项目代号被过滤后回退 INP 文件名', () => {
    expect(buildJobName({ project: '空滤器', version: '', date: '', inp: 'D:/w/长安A01_空滤器.inp' })).toBe(
      'JOB___A01____',
    );
  });
});
