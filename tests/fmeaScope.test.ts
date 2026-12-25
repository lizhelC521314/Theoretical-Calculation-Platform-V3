/**
 * 项目 / 产线范围权限回归测试（《FMEA 库建立策略》9.2 权限范围维度）
 *
 * 语义：范围为空或库管理员 / 系统管理员 = 全库；
 * 配置范围后按「关联项目 / 型号 / 产线」包含匹配（不区分大小写）；
 * 未填关联项目的通用条目不受范围限制，避免存量条目全被挡。
 */
import { describe, expect, it } from 'vitest';
import {
  canEdit,
  canExport,
  canView,
  canViewIgnoringScope,
  fmeaScopeSummary,
  hasFullScope,
  isProjectInScope,
  isRecordInScope,
  resolveFmeaScopes,
  type FmeaActor,
} from '../src/report/fmeaPermissions';

const engineer = (scopes: string[]): FmeaActor => ({
  username: 'u1',
  role: 'engineer',
  fmeaRole: '分析师',
  clearance: '内部',
  fmeaScopes: scopes,
});

const recIn = (project: string) => ({ confidentiality: '内部', linkedProject: project, createdBy: 'u1', status: 'draft' });

describe('范围解析与匹配', () => {
  it('范围规范化：去空、去重、保持顺序', () => {
    expect(resolveFmeaScopes({ fmeaScopes: [' A项目 ', '', 'A项目', 'B产线'] })).toEqual(['A项目', 'B产线']);
    expect(resolveFmeaScopes({})).toEqual([]);
  });

  it('全库范围：管理员 / 库管理员 / 未配置范围', () => {
    expect(hasFullScope({ username: 'a', role: 'admin' })).toBe(true);
    expect(hasFullScope({ username: 'a', role: 'engineer', fmeaRole: '库管理员' })).toBe(true);
    expect(hasFullScope(engineer([]))).toBe(true);
    expect(hasFullScope(engineer(['A项目']))).toBe(false);
    expect(fmeaScopeSummary(engineer(['A项目', 'B产线']))).toBe('A项目、B产线');
    expect(fmeaScopeSummary(engineer([]))).toBe('全库');
  });

  it('包含匹配、不区分大小写；关联项目为空视为通用条目', () => {
    const actor = engineer(['prj-a', 'B产线']);
    expect(isProjectInScope('PRJ-A-2026 进气系统', actor)).toBe(true);
    expect(isProjectInScope('b产线 试制', actor)).toBe(true);
    expect(isProjectInScope('C项目', actor)).toBe(false);
    // 未填关联项目：通用条目，不按范围隔离
    expect(isProjectInScope('', actor)).toBe(true);
    expect(isRecordInScope({ linkedProject: '' }, actor)).toBe(true);
    expect(isRecordInScope(recIn('C项目'), actor)).toBe(false);
  });
});

describe('范围叠加到查看 / 编辑 / 导出', () => {
  const actor = engineer(['A项目']);

  it('范围外记录不可查看、不可编辑、不可导出', () => {
    expect(canView(recIn('A项目-进气'), actor)).toBe(true);
    expect(canView(recIn('C项目'), actor)).toBe(false);
    expect(canEdit(recIn('C项目'), actor)).toBe(false);
    expect(canExport(recIn('C项目'), actor)).toBe(false);
    // 密级判定本身与范围解耦，便于界面统计「范围外隐藏」条数
    expect(canViewIgnoringScope(recIn('C项目'), actor)).toBe(true);
  });

  it('未配置范围的账号行为与之前一致', () => {
    const free = engineer([]);
    expect(canView(recIn('C项目'), free)).toBe(true);
    expect(canEdit(recIn('C项目'), free)).toBe(true);
  });

  it('库管理员忽略范围限制', () => {
    const admin: FmeaActor = { username: 'adm', role: 'engineer', fmeaRole: '库管理员', clearance: '内部', fmeaScopes: ['A项目'] };
    expect(canView(recIn('C项目'), admin)).toBe(true);
    expect(canEdit(recIn('C项目'), admin)).toBe(true);
    expect(canExport(recIn('C项目'), admin)).toBe(true);
  });
});
