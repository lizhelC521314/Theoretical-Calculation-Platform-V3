---
name: material-database-msi-release
description: 重新构建并发布材料数据库版 MSI 安装包。当用户修改材料数据库版功能并要求打包、重新生成安装包，或需要更新交付目录安装包与 SHA256 时使用。不用于科研版或标准版发布。
---

# 材料数据库 MSI 发布

把“材料数据库版改完后重新打包并更新交付目录校验”固化为固定流程，避免漏构建、漏更新哈希，或误改科研版 / 标准版安装包。

## 何时使用

- 已修改材料数据库版代码，用户要求“打包”“重新生成安装包”“更新材料数据库安装包”
- 材料数据库版有新功能、文案、字段或曲线改动，需要替换 `deliverables\v1.0.0\材料数据库\材料数据库 1.0.0.msi`
- 需要同步更新 `deliverables\v1.0.0\SHA256SUMS.txt` 与 README 中的材料数据库条目

不适用：
- 科研版或标准版构建
- 仅改说明文档但未涉及可执行安装包
- 用户只要求查看代码或解释功能

## 固定命令

工作目录始终为：

```text
d:\CTR-code\Theoretical-Calculation-Platform
```

### 1. 构建材料数据库版前端

```powershell
npm run build:web:material
```

该命令已包含 `tsc --noEmit`，类型错误会直接中断构建。

### 2. 打包 MSI

```powershell
npx electron-builder --config electron-builder.material.config.cjs --win msi '-c.win.artifactName=材料数据库 ${version}.${ext}'
```

如果遇到 `spawn UNKNOWN`、缓存权限或打包器异常，使用：

```powershell
npx electron-builder --config electron-builder.material.config.cjs --win msi '-c.win.artifactName=材料数据库 ${version}.${ext}'
```

并为该命令开启非沙箱执行（本项目历史上需要关闭沙箱才能稳定完成 electron-builder 打包）。

### 3. 复制到交付目录并计算校验

```powershell
Copy-Item "d:\CTR-code\Theoretical-Calculation-Platform\release-material\材料数据库 1.0.0.msi" "d:\CTR-code\Theoretical-Calculation-Platform\deliverables\v1.0.0\材料数据库\材料数据库 1.0.0.msi" -Force
$f = "d:\CTR-code\Theoretical-Calculation-Platform\deliverables\v1.0.0\材料数据库\材料数据库 1.0.0.msi"
$i = Get-Item $f
"Bytes=$($i.Length)"
"SHA256=$((Get-FileHash $f -Algorithm SHA256).Hash.ToLower())"
```

## 必做更新

每次成功打包后，必须更新以下文件中的材料数据库条目：

1. `deliverables\v1.0.0\SHA256SUMS.txt`
   - 更新 `材料数据库 1.0.0.msi` 对应行的 SHA256 与字节数。
   - 保留旧的 `材料数据库 Setup 1.0.0.exe` 作废说明，不要删除。
2. `deliverables\v1.0.0\README.md`
   - 更新材料数据库行的说明与体积。
   - 不要改动科研版和标准版条目。

## 测试建议

按改动范围选择：

- 仅材料库逻辑改动：先运行 `npm test -- --run tests/material.test.ts`。
- 涉及公共模块或不确定影响范围：运行完整 `npm test`。
- 打包前至少确认 `npm run build:web:material` 通过。

## 验收清单

- [ ] `npm run build:web:material` 成功
- [ ] `release-material\材料数据库 1.0.0.msi` 生成成功
- [ ] 安装包已复制到 `deliverables\v1.0.0\材料数据库\材料数据库 1.0.0.msi`
- [ ] `SHA256SUMS.txt` 已更新为最新哈希和字节数
- [ ] README 材料数据库行已更新
- [ ] 科研版和标准版交付物未被覆盖或修改
- [ ] 回复中给出安装包 `computer://` 链接、字节数和 SHA256

## 注意事项

- 不要用科研版或标准版命令替代材料数据库版构建。
- 不要只复制旧安装包；必须先重新构建当前 `dist`，再执行 MSI 打包。
- 如果材料数据库版数据路径或版本识别逻辑变化，先检查 `electron\main.cjs` 与 `src\edition.ts`，再进入发布流程。
- Windows PowerShell 5 不支持 `&&`，命令之间使用分号或分开执行。
