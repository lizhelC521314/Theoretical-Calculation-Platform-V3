/**
 * FMEA 旧版本只读归档（_history）回归测试
 *
 * 直接调用 electron/fmeaParquet.cjs 的真实 Parquet 读写，验证：
 * 1) 升版时把当前文件归档为 `<编号>@<版本>-r<修订>.parquet`；
 * 2) 同版本同修订不重复归档（重复保存不产生垃圾文件）；
 * 3) 历史版本清单按修订号倒序，且能原样读回快照；现行文件保持最新版本。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildFmeaRecord, emptyFmeaDraft } from '../src/report/fmea';

const require = createRequire(import.meta.url);
const { writeFmeaParquet, readFmeaParquet, archiveFmeaVersion, listFmeaVersions } = require(
  '../electron/fmeaParquet.cjs',
);

const ID = 'FM-CAS-CASE-A-0001';
const FILE = `${ID}.parquet`;

/** 造一条指定版本 / 修订号的记录（buildFmeaRecord 的 revision 由 meta 推导，这里显式覆盖） */
function makeRecord(version: string, revision: number, failureMode: string) {
  const rec = buildFmeaRecord(
    { ...emptyFmeaDraft(), failureMode, action: '根部加厚', owner: '张三', version },
    { id: ID, username: 'u1' },
  );
  return { ...rec, revision };
}

let dir = '';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmea-history-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('旧版本只读归档', () => {
  it('升版归档：文件进入 _history，命名带版本与修订号，快照可读回', async () => {
    const filePath = path.join(dir, FILE);
    const v10 = makeRecord('V1.0', 3, '卡扣根部断裂');
    await writeFmeaParquet(filePath, v10, false);

    expect(archiveFmeaVersion(filePath, v10)).toBe(`${ID}@V1.0-r3.parquet`);
    // 同版本同修订重复归档返回空串，不产生重复文件
    expect(archiveFmeaVersion(filePath, v10)).toBe('');

    // 覆盖写新版本
    const v11 = makeRecord('V1.1', 4, '卡扣根部断裂（增加加强筋）');
    await writeFmeaParquet(filePath, v11, true);

    const list = listFmeaVersions(filePath);
    expect(list).toHaveLength(1);
    expect(list[0].version).toBe('V1.0');
    expect(list[0].revision).toBe(3);
    expect(list[0].path.startsWith(path.join(dir, '_history'))).toBe(true);

    const snap = await readFmeaParquet(list[0].path);
    expect(snap.version).toBe('V1.0');
    expect(snap.failureMode).toBe('卡扣根部断裂');

    const current = await readFmeaParquet(filePath);
    expect(current.version).toBe('V1.1');
    expect(current.failureMode).toBe('卡扣根部断裂（增加加强筋）');
  });

  it('清单按修订号倒序，且只列出本条目的历史版本', async () => {
    const filePath = path.join(dir, FILE);
    // 归档现行版本（V1.1 / r4）：与主进程一致，用磁盘上的快照信息命名
    const current = await readFmeaParquet(filePath);
    expect(archiveFmeaVersion(filePath, current)).toBe(`${ID}@V1.1-r4.parquet`);

    // 另一个条目的历史版本不应混入本条目清单
    const otherId = 'FM-CAS-CASE-A-0002';
    const otherPath = path.join(dir, `${otherId}.parquet`);
    const other = { ...makeRecord('V2.0', 7, '壳体漏气'), id: otherId };
    await writeFmeaParquet(otherPath, other, false);
    archiveFmeaVersion(otherPath, other);

    const list = listFmeaVersions(filePath);
    expect(list.map((v: { revision: number }) => v.revision)).toEqual([4, 3]);
    expect(list.every((v: { name: string }) => v.name.startsWith(`${ID}@`))).toBe(true);
  });

  it('文件不存在时不归档，清单为空', () => {
    const missing = path.join(dir, 'FM-CAS-CASE-A-9999.parquet');
    expect(archiveFmeaVersion(missing, makeRecord('V1.0', 1, 'X'))).toBe('');
    expect(listFmeaVersions(missing)).toEqual([]);
  });
});
