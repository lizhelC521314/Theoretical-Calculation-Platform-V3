/**
 * CAE 任务库（共享盘 JSON 文件）
 *
 * 多人同时在共享盘读写同一个文件，必须避免「读-改-写」互相覆盖：
 *   1. 写操作先用独占方式创建 tasks.lock 文件，拿不到锁就短暂重试；
 *   2. 落盘用「临时文件 + rename」原子替换，避免写到一半崩溃留下半个文件；
 *   3. 进程异常退出残留的锁，超过 30 秒视为失效自动清理。
 */
const path = require('node:path');
const fs = require('node:fs');

const LOCK_TIMEOUT_MS = 8000;
const LOCK_STALE_MS = 30000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = function createCaeWorkStore({ root }) {
  const file = path.join(root, 'tasks.json');
  const membersFile = path.join(root, 'members.json');
  const lockFile = path.join(root, 'tasks.lock');

  function ensureDir() {
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  }

  async function withLock(fn) {
    ensureDir();
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let fd = null;
    while (fd === null) {
      try {
        fd = fs.openSync(lockFile, 'wx');
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        // 残留锁清理：异常退出时锁文件不会被删除
        try {
          const st = fs.statSync(lockFile);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lockFile);
        } catch {
          /* 锁刚被释放，下一轮重试即可 */
        }
        if (Date.now() > deadline) throw new Error('共享盘任务库正忙，请稍后重试');
        await sleep(80);
      }
    }
    try {
      return await fn();
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        /* 忽略 */
      }
      try {
        fs.unlinkSync(lockFile);
      } catch {
        /* 忽略 */
      }
    }
  }

  function readJson(target) {
    if (!fs.existsSync(target)) return [];
    const text = fs.readFileSync(target, 'utf8');
    if (!text.trim()) return [];
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
  }

  function writeJson(target, items) {
    ensureDir();
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  }

  function readAll() {
    return readJson(file);
  }

  function writeAll(tasks) {
    writeJson(file, tasks);
  }

  return {
    root,
    file,
    membersFile,
    /** 读取全部任务单 */
    list: () => withLock(async () => readAll()),
    /**
     * 新增或更新一条任务单。
     * baseUpdatedAt 用于乐观并发校验：与库中记录不一致说明已被他人修改，返回冲突。
     */
    upsert: (task, baseUpdatedAt) =>
      withLock(async () => {
        const tasks = readAll();
        const idx = tasks.findIndex((t) => t && t.id === task.id);
        if (idx >= 0) {
          const current = tasks[idx];
          if (baseUpdatedAt && current.updatedAt && current.updatedAt !== baseUpdatedAt) {
            return {
              ok: false,
              conflict: true,
              message: '该任务单已被他人更新，请刷新后重试',
              task: current,
            };
          }
          tasks[idx] = task;
        } else {
          tasks.push(task);
        }
        writeAll(tasks);
        return { ok: true, task };
      }),
    /** 人员岗位清单（附表 12 定额口径） */
    listMembers: () => withLock(async () => readJson(membersFile)),
    /** 新增或更新一条人员岗位 */
    saveMember: (member) =>
      withLock(async () => {
        const members = readJson(membersFile);
        const idx = members.findIndex((m) => m && m.username === member.username);
        if (idx >= 0) members[idx] = member;
        else members.push(member);
        writeJson(membersFile, members);
        return { ok: true, member };
      }),
    /**
     * 旧任务补齐用户名快照：账号重装 / 删除后重新注册会生成新ID，
     * 由调用方按「唯一姓名匹配」返回补丁，写回任务库后续按用户名关联。
     */
    migrateUserKeys: (resolve) =>
      withLock(async () => {
        const tasks = readAll();
        let changed = false;
        for (const t of tasks) {
          if (!t) continue;
          const patch = resolve(t);
          if (patch && Object.keys(patch).length > 0) {
            Object.assign(t, patch);
            changed = true;
          }
        }
        if (changed) writeAll(tasks);
        return tasks;
      }),
  };
};
