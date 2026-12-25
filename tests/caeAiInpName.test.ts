import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseInpName, buildReportTitle, reportFileBase } = require('../electron/caeAiInpName.cjs');

describe('CAE_AI：INP 文件名解析（与 CAE-AI 启动器 Parse-InpName 一致）', () => {
  it('规范命名：客户_项目代号_产品_自由模态_版本_日期', () => {
    const info = parseInpName('D:/CAE-AI-TEST/长安A01_G空滤器自由模态-V1-20261214.inp');
    expect(info).toMatchObject({
      stem: '长安A01_G空滤器自由模态-V1-20261214',
      customer: '长安',
      // 项目代号允许字母/数字/横线/下划线：A01_G 整体识别，剩余部分才是产品
      project: 'A01_G',
      product: '空滤器',
      // 原版正则要求 V 后带小数点版本号（V1.0），V1 不识别为版本
      version: '',
      date: '2026-12-14',
      mode: 'free',
    });
  });

  it('带小数点的版本号可识别', () => {
    const info = parseInpName('长安A01_G空滤器自由模态-V1.0-20261214.inp');
    expect(info).toMatchObject({ version: 'V1.0', project: 'A01_G', product: '空滤器' });
  });

  it('约束模态与小数版本号', () => {
    const info = parseInpName('长城_B08_空滤器_约束模态_V2.1_20261126.inp');
    expect(info).toMatchObject({
      customer: '长城',
      project: 'B08',
      product: '空滤器',
      version: 'V2.1',
      date: '2026-11-26',
      mode: 'constrained',
    });
  });

  it('识别不到版本/日期/模态时不解析客户项目产品，避免误判', () => {
    const info = parseInpName('model_c3d10.inp');
    expect(info.customer).toBe('');
    expect(info.project).toBe('');
    expect(info.product).toBe('');
    expect(info.version).toBe('');
    expect(info.mode).toBe('');
  });

  it('客户/项目都识别不出时退化为按分隔符拆分', () => {
    const info = parseInpName('模态_V1_20260101.inp');
    expect(info.project).toBe('模态');
    expect(info.customer).toBe('');
  });
});

describe('CAE_AI：报告标题与报告文件名', () => {
  it('项目非空：客户+项目+产品+模态类型+分析报告（去空格）', () => {
    expect(
      buildReportTitle({
        title: '',
        customer: '长安',
        project: 'A01',
        product: 'G空滤器',
        analysisType: 'free',
        inp: '长安A01_G空滤器自由模态-V1-20261214.inp',
      }),
    ).toBe('长安A01G空滤器自由模态分析报告');
    expect(
      buildReportTitle({
        title: '',
        customer: '长城',
        project: 'B08',
        product: '空滤器',
        analysisType: 'constrained',
        inp: 'x.inp',
      }),
    ).toBe('长城B08空滤器约束模态分析报告');
  });

  it('项目为空：回退「INP 文件名 模态分析报告」', () => {
    expect(
      buildReportTitle({ title: '', project: '', inp: 'D:/work/model_c3d10.inp' }),
    ).toBe('model_c3d10 模态分析报告');
  });

  it('界面手填标题优先，且去掉空格', () => {
    expect(
      buildReportTitle({ title: ' 自定义 标题 ', project: 'A01', inp: 'x.inp' }),
    ).toBe('自定义标题');
  });

  it('报告文件名 = 标题-版本-日期；版本/日期有才拼接', () => {
    expect(reportFileBase('长安A01G空滤器自由模态分析报告', 'V1', '2026-12-14')).toBe(
      '长安A01G空滤器自由模态分析报告-V1-2026-12-14',
    );
    expect(reportFileBase('长安A01G空滤器自由模态分析报告', 'V1', '')).toBe(
      '长安A01G空滤器自由模态分析报告-V1',
    );
    expect(reportFileBase('model_c3d10 模态分析报告', '', '')).toBe('model_c3d10模态分析报告');
  });
});
