import { describe, expect, it } from 'vitest';
import {
  JOB_ROLES,
  caeModulesOf,
  canUseCaeModule,
  isCaeLeader,
  legacyRoleOf,
  resolveJobRole,
  type JobRole,
} from '../src/roles';

/** 旧账号：无 jobRole，按 role 推导 */
describe('resolveJobRole 兼容旧账号', () => {
  it('管理员视为 CAE室主任', () => {
    expect(resolveJobRole({ role: 'admin' })).toBe('CAE室主任');
  });

  it('工程师视为 CAE工程师', () => {
    expect(resolveJobRole({ role: 'engineer' })).toBe('CAE工程师');
  });

  it('已有合法 jobRole 时优先返回', () => {
    expect(resolveJobRole({ role: 'engineer', jobRole: '技术部长' })).toBe('技术部长');
  });

  it('非法 jobRole 回落按 role 推导', () => {
    expect(resolveJobRole({ role: 'engineer', jobRole: '未知角色' })).toBe('CAE工程师');
  });
});

/** 岗位角色与旧 role 字段的映射 */
describe('legacyRoleOf 仅 CAE室主任为管理员', () => {
  it('CAE室主任 → admin', () => {
    expect(legacyRoleOf('CAE室主任')).toBe('admin');
  });

  it('其余角色 → engineer', () => {
    for (const role of JOB_ROLES.filter((r) => r !== 'CAE室主任')) {
      expect(legacyRoleOf(role)).toBe('engineer');
    }
  });
});

/** 各角色可访问的 CAE 子模块 */
describe('caeModulesOf 角色模块权限', () => {
  const expectMap: Record<JobRole, string[]> = {
    技术部长: [],
    技术总工: [],
    CAE室主任: ['assign', 'manage', 'demand'],
    产品工程师: ['demand'],
    CAE工程师: ['manage'],
  };

  for (const role of JOB_ROLES) {
    it(`${role} 可访问 ${expectMap[role].join('、') || '无 CAE 子模块'}`, () => {
      expect(caeModulesOf({ role: legacyRoleOf(role), jobRole: role })).toEqual(expectMap[role]);
    });
  }

  it('canUseCaeModule 与角色能力一致', () => {
    expect(canUseCaeModule({ role: 'admin', jobRole: 'CAE室主任' }, 'assign')).toBe(true);
    expect(canUseCaeModule({ role: 'engineer', jobRole: '产品工程师' }, 'demand')).toBe(true);
    expect(canUseCaeModule({ role: 'engineer', jobRole: '产品工程师' }, 'manage')).toBe(false);
    expect(canUseCaeModule({ role: 'engineer', jobRole: 'CAE工程师' }, 'manage')).toBe(true);
    expect(canUseCaeModule({ role: 'engineer', jobRole: 'CAE工程师' }, 'demand')).toBe(false);
    expect(canUseCaeModule({ role: 'engineer', jobRole: '技术部长' }, 'manage')).toBe(false);
    expect(canUseCaeModule({ role: 'engineer', jobRole: '技术总工' }, 'demand')).toBe(false);
  });
});

describe('isCaeLeader 只认 CAE室主任', () => {
  it('CAE室主任为领导', () => {
    expect(isCaeLeader({ role: 'admin', jobRole: 'CAE室主任' })).toBe(true);
  });

  it('旧管理员账号推导为领导', () => {
    expect(isCaeLeader({ role: 'admin' })).toBe(true);
  });

  it('其他角色都不是领导', () => {
    for (const role of JOB_ROLES.filter((r) => r !== 'CAE室主任')) {
      expect(isCaeLeader({ role: 'engineer', jobRole: role })).toBe(false);
    }
  });
});
