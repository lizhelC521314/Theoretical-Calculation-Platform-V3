# CAE-AI 模态分析 - 图形启动器（PowerShell + WinForms，无需安装任何组件）
# 由 CAE-AI.bat 调用
param([switch]$Preview, [switch]$SelfTest)

if ($env:CAE_AI_SELFTEST -eq '1') { $SelfTest = $true }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

# 操作者设置的临时目录记忆在 %APPDATA%\CAE-AI\settings.json，下次打开自动带出
$script:SettingsPath = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'CAE-AI\settings.json'

function Get-SavedValue([string]$key) {
    try {
        if (Test-Path -LiteralPath $script:SettingsPath) {
            $cfg = Get-Content -Raw -Encoding UTF8 $script:SettingsPath | ConvertFrom-Json
            if ($cfg.$key) { return [string]$cfg.$key }
        }
    } catch { }
    return ''
}

function Get-SavedTempDir { return Get-SavedValue 'temp_dir' }
function Get-SavedTemplate { return Get-SavedValue 'template' }

function Save-Settings([string]$TempDir, [string]$Template, [string]$Analyst, [string]$Designer, [string]$Reviewer = '') {
    try {
        $dir = Split-Path $script:SettingsPath -Parent
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        (@{ temp_dir = $TempDir; template = $Template
            analyst = $Analyst; designer = $Designer; reviewer = $Reviewer } | ConvertTo-Json) |
            Set-Content -LiteralPath $script:SettingsPath -Encoding UTF8
    } catch { }
}
$LogFile = Join-Path $ScriptDir 'cae_ai_launcher.log'

function Write-LauncherLog([string]$msg) {
    try {
        $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg + "`r`n"
        [System.IO.File]::AppendAllText($LogFile, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

trap {
    $m = ($_ | Out-String)
    Write-LauncherLog ('ERROR: ' + $m)
    try {
        [void][System.Windows.Forms.MessageBox]::Show($m, 'CAE-AI 启动失败')
    } catch { }
    exit 1
}

Write-LauncherLog 'gui start (build 2026-12-11c)'

function Safe-JobName([string]$path) {
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($path)
    $safe = $stem -replace '[^0-9A-Za-z_-]', '_'
    if ([string]::IsNullOrEmpty($safe)) { $safe = 'MODAL' }
    if ($safe -notmatch '^[A-Za-z]') { $safe = 'JOB_' + $safe }
    if ($safe.Length -gt 60) { $safe = $safe.Substring(0, 60) }
    return $safe
}

function Safe-Ascii([string]$text) {
    # 只保留 ASCII 字母/数字/点/横线/下划线，中文及其它字符一律去掉
    if ([string]::IsNullOrWhiteSpace($text)) { return '' }
    $s = $text -replace '[^0-9A-Za-z._-]', ''
    $s = $s -replace '\s+', ''
    return $s
}

# INP 命名规范：客户_项目代号_产品_自由(约束)模态_V1.0_20261126.inp
# 只有识别出版本号/日期/模态类型之一时，才从文件名取客户、项目代号与产品，避免误判任意文件名
function Parse-InpName([string]$path) {
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($path)
    $info = [ordered]@{ customer = ''; project = ''; product = ''; mode = ''; version = ''; date = '' }
    if ($stem -match '[Vv](\d+(?:\.\d+)+)') { $info.version = 'V' + $Matches[1] }
    if ($stem -match '(20\d{2})[-_]?(\d{2})[-_]?(\d{2})') {
        $info.date = $Matches[1] + '-' + $Matches[2] + '-' + $Matches[3]
    }
    if ($stem -match '约束') { $info.mode = 'constrained' }
    elseif ($stem -match '自由') { $info.mode = 'free' }
    $recognized = ($info.version -ne '') -or ($info.date -ne '') -or ($info.mode -ne '')
    if ($recognized) {
        # 去掉版本号与日期，剩下“客户 + 项目代号 + 产品 [+ 模态]”
        $body = $stem
        if ($info.version) { $body = $body -replace ('[Vv]' + [regex]::Escape($info.version.Substring(1))), '' }
        $body = $body -replace '20\d{2}[-_]?\d{2}[-_]?\d{2}', ''
        $body = $body.Trim(' ', '-', '_')
        # 截掉模态关键字，前面即客户+项目代号+产品（兼容无分隔符命名）
        $prefix = $body
        foreach ($kw in @('约束模态', '自由模态', '模态')) {
            $i = $prefix.IndexOf($kw)
            if ($i -ge 0) { $prefix = $prefix.Substring(0, $i); break }
        }
        $prefix = $prefix.Trim(' ', '-', '_')
        # 客户：开头连续中文；项目代号：其后的字母/数字；产品：剩余部分
        $rest = $prefix
        $mCus = [regex]::Match($prefix, '^[\u4e00-\u9fa5]+')
        if ($mCus.Success) {
            $info.customer = $mCus.Value
            $rest = $prefix.Substring($mCus.Length).Trim(' ', '-', '_')
        }
        $mCode = [regex]::Match($rest, '^[0-9A-Za-z][0-9A-Za-z\-_]*')
        if ($mCode.Success) {
            $info.project = $mCode.Value.TrimEnd('-', '_')
            $rest = $rest.Substring($mCode.Length).Trim(' ', '-', '_')
        }
        $info.product = $rest.Trim(' ', '-', '_')
        # 客户/项目都没识别出来时，退化为按分隔符拆分
        if (-not $info.customer -and -not $info.project) {
            $parts = @($body -split '[_ ]+' | Where-Object { $_ -ne '' -and $_ -ne '-' })
            if ($parts.Count -ge 1) { $info.project = $parts[0] }
        }
    }
    return $info
}

function Fmt-Num($v) {
    if ($null -eq $v) { return '—' }
    return ([double]$v).ToString('G6', [System.Globalization.CultureInfo]::InvariantCulture)
}

function Get-InpEncoding([string]$path) {
    # 探测 INP 编码：先看 BOM；无 BOM 时严格校验 UTF-8；都不命中则退回系统默认编码（中文 Windows 即 GBK）。
    # 返回的 Encoding 同时用于读和写，保证回写时不破坏中文节点/集合名与原文件编码。
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        return New-Object System.Text.UTF8Encoding($true)   # 带 BOM
    }
    try {
        $strict = New-Object System.Text.UTF8Encoding($false, $true)
        [void]$strict.GetString($bytes)
        return New-Object System.Text.UTF8Encoding($false)    # 无 BOM 的合法 UTF-8
    } catch {
        return [System.Text.Encoding]::Default
    }
}

function Read-InpLines([string]$path) {
    return [System.IO.File]::ReadAllLines($path, (Get-InpEncoding $path))
}

# 逐行扫描 INP：收集 *MATERIAL / *ELASTIC / *DENSITY 以及各截面（单元组）的材料指派，
# 检查每个单元组的材料是否已定义、是否含密度与刚度（模态分析必需）
function Test-InpMaterials([string]$path) {
    $mats = @{}
    $secs = New-Object System.Collections.ArrayList
    $elsets = @{}
    $curMat = ''
    $curKw = ''
    $curElsetNamed = $false
    $lineNo = 0
    $reader = $null
    try {
        $reader = New-Object System.IO.StreamReader($path, (Get-InpEncoding $path))
        while ($null -ne ($raw = $reader.ReadLine())) {
            $lineNo++
            $t = $raw.Trim()
            if ($t -eq '') { continue }
            if ($t.StartsWith('**')) { continue }
            if ($t.StartsWith('*')) {
                $seg = $t.Substring(1).Split(',')
                $curKw = $seg[0].Trim().ToUpper()
                $attrs = @{}
                for ($k = 1; $k -lt $seg.Count; $k++) {
                    $p = $seg[$k].Trim()
                    if ($p -match '^([A-Za-z][A-Za-z0-9_\- ]*?)\s*=\s*(.*)$') {
                        $attrs[$Matches[1].Trim().ToUpper()] = $Matches[2].Trim()
                    }
                }
                $curElsetNamed = [bool]$attrs['ELSET']
                if ($curKw -eq 'MATERIAL') {
                    $curMat = [string]$attrs['NAME']
                    if ($curMat -and -not $mats.ContainsKey($curMat)) {
                        $mats[$curMat] = @{ rho = $null; e = $null; nu = $null
                                            density = $false; stiff = $false; line = $lineNo }
                    }
                } elseif ($curKw -match '^[A-Z][A-Z ]*SECTION$') {
                    [void]$secs.Add(@{ kind = $curKw; elset = [string]$attrs['ELSET']
                                       material = [string]$attrs['MATERIAL']; line = $lineNo })
                } elseif ($curKw -eq 'ELSET' -or $curKw -eq 'ELEMENT') {
                    if ($attrs['ELSET']) { $elsets[[string]$attrs['ELSET']] = $true }
                } elseif ($curMat -and $mats.ContainsKey($curMat)) {
                    # 刚度类本构：线弹性或超弹性等，任一存在即视为可做模态
                    if ($curKw -eq 'ELASTIC' -or $curKw -match 'HYPERELASTIC|HYPERFOAM|USER MATERIAL') {
                        $mats[$curMat].stiff = $true
                    }
                }
                continue
            }
            # ---- 数据行 ----
            if ($curKw -eq 'DENSITY' -and $curMat -and $mats.ContainsKey($curMat) -and -not $mats[$curMat].density) {
                $d = 0.0
                if ([double]::TryParse($t.Split(',')[0].Trim(), [ref]$d)) {
                    $mats[$curMat].rho = $d
                    $mats[$curMat].density = $true
                }
            } elseif ($curKw -eq 'ELASTIC' -and $curMat -and $mats.ContainsKey($curMat) -and $null -eq $mats[$curMat].e) {
                $f = $t.Split(',')
                $eVal = 0.0
                $nuVal = 0.0
                if ($f.Count -ge 2 -and [double]::TryParse($f[0].Trim(), [ref]$eVal)) {
                    [void][double]::TryParse($f[1].Trim(), [ref]$nuVal)
                    $mats[$curMat].e = $eVal
                    $mats[$curMat].nu = $nuVal
                }
            } elseif ($curKw -eq 'ELSET' -and -not $curElsetNamed) {
                # 无 ELSET= 参数时，数据行为“集合的集合”名称
                $n = $t.Split(',')[0].Trim()
                if ($n) { $elsets[$n] = $true }
            }
        }
    } finally {
        if ($reader) { $reader.Close() }
    }

    $detail = New-Object System.Text.StringBuilder
    $nErr = 0
    $nWarn = 0
    $matNames = @($mats.Keys | Sort-Object)
    $matList = New-Object System.Collections.ArrayList
    [void]$detail.AppendLine(('材料 {0} 个，截面（单元组）{1} 个' -f $matNames.Count, $secs.Count))
    [void]$detail.AppendLine('')
    foreach ($nm in $matNames) {
        $m = $mats[$nm]
        [void]$matList.Add(@{ name = $nm; e = $m.e; nu = $m.nu; rho = $m.rho
                              density = $m.density; stiff = $m.stiff })
        if ($m.e -ne $null) {
            $desc = 'E = ' + (Fmt-Num $m.e) + '，ν = ' + (Fmt-Num $m.nu)
        } else {
            $desc = '未见 *ELASTIC（超弹性等本构请人工确认）'
        }
        if ($m.density) { $desc += '；ρ = ' + (Fmt-Num $m.rho) } else { $desc += '；无密度' }
        [void]$detail.AppendLine('[材料] ' + $nm + '：' + $desc)
    }
    [void]$detail.AppendLine('')

    $usedMats = @{}
    foreach ($s in $secs) {
        $tag = $s.kind + '（第 ' + $s.line + ' 行）'
        if ($s.elset) { $tag += ' 单元组 ' + $s.elset } else { $tag += ' 未指定 ELSET' }
        if (-not $s.material) {
            [void]$detail.AppendLine('[错误] ' + $tag + '：未指定 MATERIAL')
            $nErr++
            continue
        }
        $tag += ' 材料 ' + $s.material
        if (-not $mats.ContainsKey($s.material)) {
            [void]$detail.AppendLine('[错误] ' + $tag + '：材料未在 *MATERIAL 中定义')
            $nErr++
            continue
        }
        $usedMats[$s.material] = $true
        $m = $mats[$s.material]
        $bad = @()
        if (-not $m.density) { $bad += '缺 *DENSITY' }
        if (-not $m.stiff) { $bad += '缺刚度（*ELASTIC 等）' }
        if ($bad.Count -gt 0) {
            [void]$detail.AppendLine('[错误] ' + $tag + '：' + ($bad -join '，'))
            $nErr++
        } else {
            [void]$detail.AppendLine('[OK] ' + $tag)
        }
        if ($s.elset -and -not $elsets.ContainsKey($s.elset)) {
            [void]$detail.AppendLine('[警告] ' + $s.elset + ' 未在 *ELSET/*ELEMENT 中找到定义')
            $nWarn++
        }
    }
    foreach ($nm in $matNames) {
        if (-not $usedMats.ContainsKey($nm)) {
            [void]$detail.AppendLine('[警告] 材料 ' + $nm + ' 未被任何截面引用')
            $nWarn++
        }
    }
    if ($secs.Count -eq 0) {
        [void]$detail.AppendLine('[错误] 未找到 *SOLID SECTION / *SHELL SECTION 等截面定义，无法确认单元组材料')
        $nErr++
    }
    return @{ errors = $nErr; warns = $nWarn; detail = $detail.ToString()
              materials = $matList.ToArray() }
}

# 将界面改过的材料参数写回 INP：改 *ELASTIC / *DENSITY 数据行；原来缺失则在该材料末尾补关键字
# rows: @{ name; eText; nuText; rhoText }（空字符串表示该字段未修改）
function Set-InpMaterials([string]$path, $rows) {
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($l in (Read-InpLines $path)) { $lines.Add($l) }

    $want = @{}
    foreach ($r in $rows) { $want[[string]$r.name] = $r }

    # 第一遍：定位每个材料块里 *ELASTIC / *DENSITY 的首个数据行与块末尾
    # 材料块 = *MATERIAL 之后连续的材料属性关键字；遇到结构类关键字（截面/部件/集合/分析步…）即结束
    $blocks = New-Object System.Collections.ArrayList
    $cur = $null
    $inMat = $false
    $curKw = ''
    $endPat = '^(PART|END PART|ASSEMBLY|END ASSEMBLY|INSTANCE|END INSTANCE|STEP|END STEP|NSET|ELSET|NODE|ELEMENT|HEADING|INCLUDE|SYSTEM|OUTPUT|BOUNDARY|CLOAD|DLOAD|TIE|EQUATION|RESTART|PREPRINT|AMPLITUDE|INITIAL CONDITIONS|[A-Z ]*SECTION|SURFACE[ A-Z]*|CONTACT[ A-Z]*)$'
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $t = $lines[$i].Trim()
        if ($t -eq '' -or $t.StartsWith('**')) { continue }
        if ($t.StartsWith('*')) {
            $kw = $t.Substring(1).Split(',')[0].Trim().ToUpper()
            if ($kw -eq 'MATERIAL') {
                if ($inMat -and $cur) { [void]$blocks.Add($cur) }
                $nm = ''
                $mm = [regex]::Match($t, '(?i)\bNAME\s*=\s*([^,]+)')
                if ($mm.Success) { $nm = $mm.Groups[1].Value.Trim() }
                $cur = @{ name = $nm; elastic = -1; density = -1; last = $i }
                $inMat = $true
            } elseif ($inMat -and $kw -match $endPat) {
                $inMat = $false
                [void]$blocks.Add($cur)
                $cur = $null
            }
            $curKw = $kw
            continue
        }
        if ($inMat -and $cur) {
            $cur.last = $i
            if ($curKw -eq 'ELASTIC' -and $cur.elastic -lt 0) { $cur.elastic = $i }
            elseif ($curKw -eq 'DENSITY' -and $cur.density -lt 0) { $cur.density = $i }
        }
    }
    if ($inMat -and $cur) { [void]$blocks.Add($cur) }

    # 第二遍：改已有数据行；缺失的收集为“在该材料末尾插入”
    $inserts = @{}
    $changed = 0
    foreach ($b in $blocks) {
        if (-not $want.ContainsKey($b.name)) { continue }
        $r = $want[$b.name]
        $eTxt = ([string]$r.eText).Trim()
        $nuTxt = ([string]$r.nuText).Trim()
        $rhoTxt = ([string]$r.rhoText).Trim()

        if ($b.elastic -ge 0) {
            if ($eTxt -or $nuTxt) {
                $f = $lines[$b.elastic].Split(',')
                $eOut = $eTxt
                if (-not $eOut -and $f.Count -ge 1) { $eOut = $f[0].Trim() }
                $nuOut = $nuTxt
                if (-not $nuOut -and $f.Count -ge 2) { $nuOut = $f[1].Trim() }
                if (-not $eOut) { $eOut = '0' }
                if (-not $nuOut) { $nuOut = '0.3' }
                $newLine = $eOut + ', ' + $nuOut
                if ($f.Count -gt 2) { $newLine += ',' + (($f[2..($f.Count - 1)]) -join ',') }
                if ($lines[$b.elastic] -ne $newLine) { $lines[$b.elastic] = $newLine; $changed++ }
            }
        } elseif ($eTxt) {
            # 原本没有 *ELASTIC：补一段
            $at = $b.last + 1
            if (-not $inserts.ContainsKey($at)) { $inserts[$at] = New-Object System.Collections.ArrayList }
            [void]$inserts[$at].Add('*ELASTIC')
            [void]$inserts[$at].Add($eTxt + ', ' + $(if ($nuTxt) { $nuTxt } else { '0.3' }))
            $changed++
        }

        if ($b.density -ge 0) {
            if ($rhoTxt) {
                $f = $lines[$b.density].Split(',')
                $newLine = $rhoTxt
                if ($f.Count -gt 1) { $newLine += ',' + (($f[1..($f.Count - 1)]) -join ',') }
                if ($lines[$b.density] -ne $newLine) { $lines[$b.density] = $newLine; $changed++ }
            }
        } elseif ($rhoTxt) {
            $at = $b.last + 1
            if (-not $inserts.ContainsKey($at)) { $inserts[$at] = New-Object System.Collections.ArrayList }
            [void]$inserts[$at].Add('*DENSITY')
            [void]$inserts[$at].Add($rhoTxt + ',')
            $changed++
        }
    }
    if ($changed -le 0) { return @{ changed = 0; backup = ''; mismatches = @() } }

    # 从后往前插入，避免行号错位
    $positions = @($inserts.Keys | Sort-Object -Descending)
    foreach ($p in $positions) {
        $lines.InsertRange([int]$p, [string[]]$inserts[$p].ToArray())
    }

    $bak = $path + '.caeai-bak'
    if (-not (Test-Path -LiteralPath $bak)) { [System.IO.File]::Copy($path, $bak) }
    [System.IO.File]::WriteAllLines($path, $lines.ToArray(), (Get-InpEncoding $path))

    # 写后回读校验：确认新参数确实落到文件里（写失败/被占用/被回滚时能立刻发现）
    $mismatches = New-Object System.Collections.ArrayList
    try {
        $chk = Test-InpMaterials $path
        $got = @{}
        foreach ($m in $chk.materials) { $got[[string]$m.name] = $m }
        foreach ($r in $rows) {
            $nm = [string]$r.name
            if (-not $got.ContainsKey($nm)) {
                [void]$mismatches.Add('材料 ' + $nm + ' 写入后在 INP 中找不到')
                continue
            }
            $m = $got[$nm]
            foreach ($p in @(@('E', (Fmt-Num $m.e), $r.eText), @('ν', (Fmt-Num $m.nu), $r.nuText),
                             @('ρ', (Fmt-Num $m.rho), $r.rhoText))) {
                if (-not $p[2]) { continue }
                $want = 0.0
                if (-not [double]::TryParse([string]$p[2], [ref]$want)) { continue }
                $act = $null
                if ($p[0] -eq 'E') { $act = $m.e } elseif ($p[0] -eq 'ν') { $act = $m.nu } else { $act = $m.rho }
                if ($null -eq $act) {
                    [void]$mismatches.Add($nm + ' 的 ' + $p[0] + ' 写入后为空')
                    continue
                }
                $den = [math]::Max([math]::Abs($want), 1e-30)
                if ([math]::Abs([double]$act - $want) / $den -gt 1e-6) {
                    [void]$mismatches.Add(('{0} 的 {1}：期望 {2}，文件内为 {3}' -f $nm, $p[0], $p[2], $p[1]))
                }
            }
        }
    } catch { }
    return @{ changed = $changed; backup = $bak; mismatches = $mismatches.ToArray() }
}

function Test-SameInp {
    # 校验两个 INP 是否同一文件：文件名一致；都能取到文件大小时大小也必须一致
    param([string]$A, [string]$B)
    if ([string]::IsNullOrWhiteSpace($A) -or [string]::IsNullOrWhiteSpace($B)) { return $true }
    $na = [System.IO.Path]::GetFileName($A).ToLower()
    $nb = [System.IO.Path]::GetFileName($B).ToLower()
    if ($na -ne $nb) { return $false }
    try {
        if ((Test-Path -LiteralPath $A) -and (Test-Path -LiteralPath $B)) {
            if ((Get-Item -LiteralPath $A).Length -ne (Get-Item -LiteralPath $B).Length) { return $false }
        }
    } catch { }
    return $true
}

function Build-Job {
    param(
        [string]$Inp, [string]$WorkDir, [string]$Template,
        [int]$Cpus, [int]$MemGb, [int]$Modes, [double]$Filter,
        [string]$Project, [string]$Analyst, [string]$Designer,
        [string]$Reviewer, [string]$Date, [string]$Version, [string]$Target = '',
        [string]$AnalysisType = 'free', [string]$TempDir = '',
        [string]$Customer = '', [string]$Product = '', [string]$AbqVersion = 'auto'
    )
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($Inp)
    # 从 INP 文件名解析客户/项目代号/版本/日期；解析到的值优先于界面输入
    $nameInfo = Parse-InpName $Inp
    # 报告信息以界面（封面产品信息区）为准：界面有值用界面的，留空才回退文件名解析值
    if ([string]::IsNullOrWhiteSpace($Customer)) { $Customer = $nameInfo.customer }
    if ([string]::IsNullOrWhiteSpace($Project)) { $Project = $nameInfo.project }
    if ([string]::IsNullOrWhiteSpace($Product)) { $Product = $nameInfo.product }
    if ([string]::IsNullOrWhiteSpace($Version)) { $Version = $nameInfo.version }
    if ([string]::IsNullOrWhiteSpace($Date)) { $Date = $nameInfo.date }
    # 计算产物（作业/ODB/云图/报告）统一命名：项目代号-版本号-日期，纯英文
    $outParts = @()
    $pAscii = Safe-Ascii $Project
    $vAscii = Safe-Ascii $Version
    $dAscii = Safe-Ascii $Date
    if ($pAscii) { $outParts += $pAscii }
    if ($vAscii) { $outParts += $vAscii }
    if ($dAscii) { $outParts += $dAscii }
    $outBase = ($outParts -join '-')
    if ([string]::IsNullOrEmpty($outBase)) { $outBase = Safe-JobName $Inp }
    # 作业名只用字母/数字/横线/下划线（Abaqus 作业名不放点号）
    $jobName = $outBase -replace '[^0-9A-Za-z_-]', '_'
    if ($jobName -notmatch '^[A-Za-z]') { $jobName = 'JOB_' + $jobName }
    if ($jobName.Length -gt 60) { $jobName = $jobName.Substring(0, 60) }
    # 标题 = 客户+项目+产品+模态类型+分析报告（以界面信息为准，不含空格）
    $modeText = '自由模态'
    if ($AnalysisType -eq 'constrained') { $modeText = '约束模态' }
    if ([string]::IsNullOrWhiteSpace($Project)) {
        $title = "$stem 模态分析报告"
    } else {
        $prefix = @()
        if ($Customer) { $prefix += $Customer }
        $prefix += $Project
        if ($Product) { $prefix += $Product }
        $prefix += $modeText
        $title = ($prefix -join '') + '分析报告'
    }
    $title = $title -replace '\s+', ''
    # 报告文件名 = 封面标题-版本-日期（保持原规则，可含中文）
    $fileBase = $title
    if ($Version) { $fileBase += '-' + $Version }
    if ($Date) { $fileBase += '-' + $Date }
    $fileBase = ($fileBase -replace '[\\/:*?"<>|]', '_') -replace '\s+', ''
    $reportOut = Join-Path $WorkDir ($fileBase + '.pptx')

    $job = [ordered]@{
        input_inp = ($Inp -replace '\\', '/')
        work_dir  = ($WorkDir -replace '\\', '/')
        upgrade   = [ordered]@{ enabled = $false }
        modal     = [ordered]@{
            analysis_type   = $AnalysisType
            num_eigen       = $Modes
            retry_num_eigen = $Modes
            required_modes  = [Math]::Min(4, $Modes)
            filter_min_hz   = $Filter
            eigen_solver    = 'LANCZOS'
        }
        job       = [ordered]@{
            name            = $jobName
            cpus            = $Cpus
            mp_mode         = 'THREADS'
            timeout_minutes = 600
            abaqus_version  = $AbqVersion
        }
        criterion = [ordered]@{ mode = 1; operator = '>='; value_hz = $null }
        temp_dir  = ($TempDir -replace '\\', '/')
        report    = [ordered]@{
            template     = ($Template -replace '\\', '/')
            output       = ($reportOut -replace '\\', '/')
            title        = $title
            customer     = $Customer
            product      = $Product
            project_code = $Project
            analyst      = $Analyst
            designer     = $Designer
            reviewer     = $Reviewer
            date         = $Date
            version      = $Version
        }
    }
    if ($MemGb -gt 0) { $job.job['memory_mb'] = $MemGb * 1024 }
    # 第一阶模态目标值：填了才作为判据（第 1 阶 >= 目标 Hz），留空表示不判定
    if (-not [string]::IsNullOrWhiteSpace($Target)) {
        $job.criterion['value_hz'] = [double]$Target
    }
    return $job
}

function Resolve-OutputConflict {
    # 同名处理：作业 ODB 或报告已存在时，让操作者选择 覆盖 / 另存为新名称 / 取消
    param($Job, [string]$WorkDir)
    $odbPath = Join-Path $WorkDir ($Job.job.name + '.odb')
    $repPath = [string]$Job.report.output
    $hits = @()
    if (Test-Path -LiteralPath $odbPath) { $hits += (Split-Path $odbPath -Leaf) }
    if (Test-Path -LiteralPath $repPath) { $hits += (Split-Path $repPath -Leaf) }
    if ($hits.Count -eq 0) { return $Job }

    $msg = "以下文件已存在：`r`n" + ($hits -join "`r`n") + "`r`n`r`n" +
           "是：覆盖（删除旧结果）`r`n" +
           "否：另存为新名称（追加 -r2 / -r3）`r`n" +
           "取消：返回修改参数"
    $ans = [System.Windows.Forms.MessageBox]::Show($msg, 'CAE-AI 同名文件',
        [System.Windows.Forms.MessageBoxButtons]::YesNoCancel,
        [System.Windows.Forms.MessageBoxIcon]::Warning)
    if ($ans -eq [System.Windows.Forms.DialogResult]::Cancel) {
        Write-LauncherLog ('name conflict cancelled: ' + ($hits -join ','))
        return $null
    }
    if ($ans -eq [System.Windows.Forms.DialogResult]::Yes) {
        Write-LauncherLog ('name conflict overwrite: ' + ($hits -join ','))
        return $Job
    }
    $repDir = Split-Path $repPath -Parent
    $repBase = [System.IO.Path]::GetFileNameWithoutExtension($repPath)
    for ($n = 2; $n -le 99; $n++) {
        $suffix = '-r' + $n
        $odbCand = Join-Path $WorkDir ($Job.job.name + $suffix + '.odb')
        $repCand = Join-Path $repDir ($repBase + $suffix + '.pptx')
        if ((Test-Path -LiteralPath $odbCand) -or (Test-Path -LiteralPath $repCand)) { continue }
        $Job.job.name = $Job.job.name + $suffix
        $Job.report.output = $repCand
        Write-LauncherLog ('name conflict renamed: ' + $Job.job.name)
        return $Job
    }
    [System.Windows.Forms.MessageBox]::Show('同名文件过多（-r2 ~ -r99 均被占用），请手工清理后再试。', 'CAE-AI')
    return $null
}

if ($Preview) {
    # 自检：不弹窗，只验证 JSON 组装与写盘
    $tmp = Join-Path $env:TEMP 'cae_ai_preview'
    if (-not (Test-Path $tmp)) { New-Item -ItemType Directory -Path $tmp | Out-Null }
    $fakeInp = Join-Path $tmp '长按CS75空滤器自由模态-V1.0-20261209.inp'
    if (-not (Test-Path $fakeInp)) { Set-Content -LiteralPath $fakeInp -Value '** preview' -Encoding ASCII }
    $j = Build-Job -Inp $fakeInp -WorkDir $tmp -Template 'D:/auto_modal/tpl.pptx' `
        -Cpus 32 -MemGb 60 -Modes 12 -Filter 1.0 -Project '' `
        -Analyst '张三' -Designer '李四' -Reviewer '王五' -Date '' -Version '' `
        -Target '45' -AnalysisType 'constrained' -TempDir $tmp
    $json = $j | ConvertTo-Json -Depth 6
    Write-Output $json
    exit 0
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'CAE-AI 模态分析'
$form.Size = New-Object System.Drawing.Size(820, 840)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei', 9)

function Add-Row([string]$Text, [int]$Y, [int]$Width, [int]$X = 135) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $Text
    $l.Location = New-Object System.Drawing.Point(20, ($Y + 4))
    $l.Size = New-Object System.Drawing.Size(110, 22)
    $form.Controls.Add($l)
    $t = New-Object System.Windows.Forms.TextBox
    $t.Location = New-Object System.Drawing.Point($X, $Y)
    $t.Size = New-Object System.Drawing.Size($Width, 24)
    $form.Controls.Add($t)
    return $t
}

function Add-Browse([int]$Y, [scriptblock]$OnClick) {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = '浏览...'
    $b.Location = New-Object System.Drawing.Point(670, $Y)
    $b.Size = New-Object System.Drawing.Size(110, 25)
    $b.Add_Click($OnClick)
    $form.Controls.Add($b)
    return $b
}

$script:txtInp = Add-Row 'INP 文件' 18 520
# 批量排队：多选的 INP 全部加进「计算队列」，开始计算时按队列顺序逐个串行执行
$b1 = Add-Browse 18 {
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Filter = 'Abaqus INP (*.inp)|*.inp|所有文件 (*.*)|*.*'
    $dlg.Multiselect = $true
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        # 一次可选多个；再次选择是追加，已在队列里的不重复添加
        Save-QueueSettings
        $added = 0
        foreach ($f in $dlg.FileNames) {
            $exists = $false
            foreach ($it in $script:lstQueue.Items) {
                if ([string]$it -eq [string]$f) { $exists = $true; break }
            }
            if (-not $exists) {
                [void]$script:lstQueue.Items.Add($f)
                $script:qSettings[[string]$f] = New-QueueSettings $f
                $added++
            }
        }
        if ($added -gt 0) {
            # 选中第一个：由 SelectedIndexChanged 把它的参数载入面板
            $script:lstQueue.SelectedIndex = -1
            $script:lstQueue.SelectedIndex = 0
            Sync-QueueText
        }
    }
}

$script:txtWork = Add-Row '工作目录' 58 520
$b2 = Add-Browse 58 {
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        $script:txtWork.Text = $dlg.SelectedPath
    }
}

$tplDefault = Get-SavedTemplate
if (-not $tplDefault -or -not (Test-Path -LiteralPath $tplDefault)) {
    $cand = Join-Path $ScriptDir '长城 B08 空滤器模态分析报告-V2-20261126.pptx'
    if (-not (Test-Path -LiteralPath $cand)) {
        $found = Get-ChildItem -LiteralPath $ScriptDir -Filter *.pptx -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { $cand = $found.FullName }
    }
    $tplDefault = $cand
}
$script:txtTpl = Add-Row '报告模板' 98 520
if (Test-Path -LiteralPath $tplDefault) { $script:txtTpl.Text = $tplDefault }
$b3 = Add-Browse 98 {
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Filter = 'PowerPoint (*.pptx)|*.pptx|所有文件 (*.*)|*.*'
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        $script:txtTpl.Text = $dlg.FileName
        # 第一次选择后记住，作为下次默认（可再次手动修改）
        Save-Settings $script:txtTemp.Text.Trim() $dlg.FileName `
            $script:txtAnalyst.Text.Trim() $script:txtDesigner.Text.Trim() `
            $script:txtReviewer.Text.Trim()
    }
}

$script:txtCpu = Add-Row 'CPU 核数' 138 70
$script:txtCpu.Text = '32'
$lMem = New-Object System.Windows.Forms.Label
$lMem.Text = '内存 (GB)'
$lMem.Location = New-Object System.Drawing.Point(215, 142)
$lMem.Size = New-Object System.Drawing.Size(70, 22)
$form.Controls.Add($lMem)
$script:txtMem = New-Object System.Windows.Forms.TextBox
$script:txtMem.Location = New-Object System.Drawing.Point(288, 138)
$script:txtMem.Size = New-Object System.Drawing.Size(60, 24)
$script:txtMem.Text = '0'
$form.Controls.Add($script:txtMem)
$lMemHint = New-Object System.Windows.Forms.Label
$lMemHint.Text = '(0 = 不指定)'
$lMemHint.Location = New-Object System.Drawing.Point(352, 142)
$lMemHint.Size = New-Object System.Drawing.Size(80, 22)
$form.Controls.Add($lMemHint)

$lModes = New-Object System.Windows.Forms.Label
$lModes.Text = '模态阶数'
$lModes.Location = New-Object System.Drawing.Point(436, 142)
$lModes.Size = New-Object System.Drawing.Size(65, 22)
$form.Controls.Add($lModes)
$script:txtModes = New-Object System.Windows.Forms.TextBox
$script:txtModes.Location = New-Object System.Drawing.Point(505, 138)
$script:txtModes.Size = New-Object System.Drawing.Size(55, 24)
$script:txtModes.Text = '12'
$form.Controls.Add($script:txtModes)

# Abaqus 版本选择：自动（推荐）/ 指定 2023、2025、2026
$lAbq = New-Object System.Windows.Forms.Label
$lAbq.Text = 'Abaqus 版本'
$lAbq.Location = New-Object System.Drawing.Point(566, 142)
$lAbq.Size = New-Object System.Drawing.Size(78, 22)
$form.Controls.Add($lAbq)
$script:cmbAbq = New-Object System.Windows.Forms.ComboBox
$script:cmbAbq.Location = New-Object System.Drawing.Point(644, 137)
$script:cmbAbq.Size = New-Object System.Drawing.Size(152, 24)
$script:cmbAbq.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
[void]$script:cmbAbq.Items.Add('自动（按 PATH 查找）')
[void]$script:cmbAbq.Items.Add('2026')
[void]$script:cmbAbq.Items.Add('2025')
[void]$script:cmbAbq.Items.Add('2023')
$script:cmbAbq.SelectedIndex = 0
$form.Controls.Add($script:cmbAbq)

$script:txtFilter = Add-Row '过滤下限 (Hz)' 178 80
$script:txtFilter.Text = '1.0'

$lTarget = New-Object System.Windows.Forms.Label
$lTarget.Text = '一阶目标 ≥ (Hz)'
$lTarget.Location = New-Object System.Drawing.Point(240, 182)
$lTarget.Size = New-Object System.Drawing.Size(105, 22)
$form.Controls.Add($lTarget)
$script:txtTarget = New-Object System.Windows.Forms.TextBox
$script:txtTarget.Location = New-Object System.Drawing.Point(345, 178)
$script:txtTarget.Size = New-Object System.Drawing.Size(80, 24)
$form.Controls.Add($script:txtTarget)
$lTargetHint = New-Object System.Windows.Forms.Label
$lTargetHint.Text = '(空 = 不判定)'
$lTargetHint.Location = New-Object System.Drawing.Point(432, 182)
$lTargetHint.Size = New-Object System.Drawing.Size(105, 22)
$form.Controls.Add($lTargetHint)

$script:rbFree = New-Object System.Windows.Forms.RadioButton
$script:rbFree.Text = '自由模态'
$script:rbFree.Location = New-Object System.Drawing.Point(545, 176)
$script:rbFree.Size = New-Object System.Drawing.Size(100, 24)
$script:rbFree.Checked = $true
$form.Controls.Add($script:rbFree)
$script:rbConst = New-Object System.Windows.Forms.RadioButton
$script:rbConst.Text = '约束模态'
$script:rbConst.Location = New-Object System.Drawing.Point(650, 176)
$script:rbConst.Size = New-Object System.Drawing.Size(100, 24)
$form.Controls.Add($script:rbConst)

$sep = New-Object System.Windows.Forms.Label
$sep.Text = '—— 报告信息 ——'
$sep.Location = New-Object System.Drawing.Point(20, 215)
$sep.Size = New-Object System.Drawing.Size(200, 22)
$form.Controls.Add($sep)

$script:txtCustomer = Add-Row '客户' 245 300
$script:txtProj = Add-Row '项目代号' 285 300
$script:txtProduct = Add-Row '产品' 325 300
$script:txtAnalyst = Add-Row '分析人员' 365 300
$script:txtDesigner = Add-Row '设计人员' 405 300
# 分析/设计人员输入后记住，下次打开自动带出（仍可手动修改）
$savedAnalyst = Get-SavedValue 'analyst'
if ($savedAnalyst) { $script:txtAnalyst.Text = $savedAnalyst }
$savedDesigner = Get-SavedValue 'designer'
if ($savedDesigner) { $script:txtDesigner.Text = $savedDesigner }
$script:txtReviewer = Add-Row '审核人员' 445 300
$savedReviewer = Get-SavedValue 'reviewer'
if ($savedReviewer) { $script:txtReviewer.Text = $savedReviewer }
$script:txtDate = Add-Row '时间' 485 300
$script:txtDate.Text = (Get-Date -Format 'yyyy-MM-dd')
$script:txtVersion = Add-Row '版本' 525 300
$script:txtVersion.Text = 'V1.0'

# 过程临时文件目录（INP 副本、报告模板副本等）；首次指定后记忆为默认值
$script:txtTemp = Add-Row '临时目录' 565 520
$b4 = Add-Browse 565 {
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        $script:txtTemp.Text = $dlg.SelectedPath
    }
}
$savedTemp = Get-SavedTempDir
if ($savedTemp) { $script:txtTemp.Text = $savedTemp }

# ---- 计算队列：可一次加入多个 INP，每个 INP 各自保存一份面板参数 ----
$lQueue = New-Object System.Windows.Forms.Label
$lQueue.Text = '计算队列'
$lQueue.Location = New-Object System.Drawing.Point(20, 598)
$lQueue.Size = New-Object System.Drawing.Size(110, 22)
$form.Controls.Add($lQueue)

$script:lstQueue = New-Object System.Windows.Forms.ListBox
$script:lstQueue.Location = New-Object System.Drawing.Point(135, 592)
$script:lstQueue.Size = New-Object System.Drawing.Size(520, 56)
$script:lstQueue.HorizontalScrollbar = $true
$script:lstQueue.SelectionMode = [System.Windows.Forms.SelectionMode]::One
$form.Controls.Add($script:lstQueue)

$btnQRemove = New-Object System.Windows.Forms.Button
$btnQRemove.Text = '移除选中'
$btnQRemove.Location = New-Object System.Drawing.Point(670, 592)
$btnQRemove.Size = New-Object System.Drawing.Size(110, 26)
$form.Controls.Add($btnQRemove)

$btnQClear = New-Object System.Windows.Forms.Button
$btnQClear.Text = '清空队列'
$btnQClear.Location = New-Object System.Drawing.Point(670, 622)
$btnQClear.Size = New-Object System.Drawing.Size(110, 26)
$form.Controls.Add($btnQClear)

# 每个 INP 各自的面板参数（键 = INP 全路径）；切换队列项时自动存取
$script:qSettings = @{}
$script:curQueuePath = ''

# 面板 → 参数表
function Get-PanelSettings {
    $s = @{}
    $s.customer = $script:txtCustomer.Text.Trim()
    $s.project = $script:txtProj.Text.Trim()
    $s.product = $script:txtProduct.Text.Trim()
    $s.analyst = $script:txtAnalyst.Text.Trim()
    $s.designer = $script:txtDesigner.Text.Trim()
    $s.reviewer = $script:txtReviewer.Text.Trim()
    $s.date = $script:txtDate.Text.Trim()
    $s.version = $script:txtVersion.Text.Trim()
    $s.cpus = $script:txtCpu.Text.Trim()
    $s.mem = $script:txtMem.Text.Trim()
    $s.modes = $script:txtModes.Text.Trim()
    $s.filter = $script:txtFilter.Text.Trim()
    $s.target = $script:txtTarget.Text.Trim()
    if ($script:rbConst.Checked) { $s.analysis = 'constrained' } else { $s.analysis = 'free' }
    return $s
}

# 参数表 → 面板
function Set-PanelSettings($s) {
    if ($null -eq $s) { return }
    $script:txtCustomer.Text = [string]$s.customer
    $script:txtProj.Text = [string]$s.project
    $script:txtProduct.Text = [string]$s.product
    $script:txtAnalyst.Text = [string]$s.analyst
    $script:txtDesigner.Text = [string]$s.designer
    $script:txtReviewer.Text = [string]$s.reviewer
    $script:txtDate.Text = [string]$s.date
    $script:txtVersion.Text = [string]$s.version
    $script:txtCpu.Text = [string]$s.cpus
    $script:txtMem.Text = [string]$s.mem
    $script:txtModes.Text = [string]$s.modes
    $script:txtFilter.Text = [string]$s.filter
    $script:txtTarget.Text = [string]$s.target
    if ([string]$s.analysis -eq 'constrained') { $script:rbConst.Checked = $true }
    else { $script:rbFree.Checked = $true }
}

# 新加入的 INP：先继承面板当前值，再按文件名解析出项目信息
function New-QueueSettings([string]$path) {
    $s = Get-PanelSettings
    $info = Parse-InpName $path
    if ($info.customer) { $s.customer = $info.customer }
    if ($info.project) { $s.project = $info.project }
    if ($info.product) { $s.product = $info.product }
    if ($info.version) { $s.version = $info.version }
    if ($info.date) { $s.date = $info.date }
    if ($info.mode -eq 'constrained') { $s.analysis = 'constrained' }
    elseif ($info.mode -eq 'free') { $s.analysis = 'free' }
    return $s
}

# 把面板上正在显示的 INP 的参数存回队列
function Save-QueueSettings {
    if ($script:curQueuePath) { $script:qSettings[$script:curQueuePath] = Get-PanelSettings }
}

# 把队列里某个 INP 的参数载入面板，并刷新材料检查
function Use-QueueItem([string]$path) {
    $script:curQueuePath = $path
    $script:txtInp.Text = $path
    if (-not $script:qSettings.ContainsKey($path)) { $script:qSettings[$path] = New-QueueSettings $path }
    Set-PanelSettings $script:qSettings[$path]
    $script:txtWork.Text = Split-Path $path -Parent
    Update-InpCheck $path
    # 换了 INP：之前的模型准备结果失效
    $script:prepResult = $null
    if ($script:btnMeshCheck) { $script:btnMeshCheck.Enabled = $false }
}

function Sync-QueueText {
    $n = $script:lstQueue.Items.Count
    if ($n -gt 0) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 80, 160)
        $status.Text = ('计算队列共 {0} 个 INP，当前第 {1} 个（切换队列项可分别设置参与参数）' -f `
            $n, ($script:lstQueue.SelectedIndex + 1))
    } else {
        $script:txtInp.Text = ''
        $status.ForeColor = [System.Drawing.Color]::Black
        $status.Text = 'CAE-AI：选择 INP → 设置参数 → 开始计算（自动求解并生成报告）'
    }
    $status.Refresh()
}

# 切换队列项：先把面板/材料改动存回上一个 INP，再载入新 INP 的参数
$script:lstQueue.Add_SelectedIndexChanged({
    $i = $script:lstQueue.SelectedIndex
    if ($i -lt 0) { return }
    $path = [string]$script:lstQueue.Items[$i]
    if ($path -eq $script:curQueuePath) { Sync-QueueText; return }
    Save-QueueSettings
    if ($script:curQueuePath) { [void](Apply-MaterialEdits $script:curQueuePath $true) }
    Use-QueueItem $path
    Sync-QueueText
})

$btnQRemove.Add_Click({
    $i = $script:lstQueue.SelectedIndex
    if ($i -lt 0) { return }
    $p = [string]$script:lstQueue.Items[$i]
    if ($p -eq $script:curQueuePath) { $script:curQueuePath = '' }
    if ($script:qSettings.ContainsKey($p)) { $script:qSettings.Remove($p) }
    $script:lstQueue.Items.RemoveAt($i)
    if ($script:lstQueue.Items.Count -gt 0) {
        if ($i -ge $script:lstQueue.Items.Count) { $i = $script:lstQueue.Items.Count - 1 }
        $script:lstQueue.SelectedIndex = -1
        $script:lstQueue.SelectedIndex = $i
    } else {
        $script:curQueuePath = ''
        $script:txtInp.Text = ''
    }
    Sync-QueueText
})

$btnQClear.Add_Click({
    $script:lstQueue.Items.Clear()
    $script:qSettings.Clear()
    $script:curQueuePath = ''
    $script:txtInp.Text = ''
    Sync-QueueText
})

# 材料/单元组检查结果（选择 INP 后自动刷新）；上方表格可直接改 E / ν / ρ
$lCheck = New-Object System.Windows.Forms.Label
$lCheck.Text = '—— INP 材料检查 ——'
$lCheck.Location = New-Object System.Drawing.Point(455, 215)
$lCheck.Size = New-Object System.Drawing.Size(200, 22)
$form.Controls.Add($lCheck)

$script:gridMat = New-Object System.Windows.Forms.DataGridView
$script:gridMat.Location = New-Object System.Drawing.Point(455, 242)
$script:gridMat.Size = New-Object System.Drawing.Size(348, 148)
$script:gridMat.AllowUserToAddRows = $false
$script:gridMat.AllowUserToDeleteRows = $false
$script:gridMat.AllowUserToResizeRows = $false
$script:gridMat.RowHeadersVisible = $false
$script:gridMat.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::None
$script:gridMat.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::CellSelect
$script:gridMat.BackgroundColor = [System.Drawing.Color]::White
$cName = New-Object System.Windows.Forms.DataGridViewTextBoxColumn
$cName.Name = 'name'; $cName.HeaderText = '材料'; $cName.Width = 92; $cName.ReadOnly = $true
$cE = New-Object System.Windows.Forms.DataGridViewTextBoxColumn
$cE.Name = 'e'; $cE.HeaderText = 'E'; $cE.Width = 86
$cNu = New-Object System.Windows.Forms.DataGridViewTextBoxColumn
$cNu.Name = 'nu'; $cNu.HeaderText = 'ν'; $cNu.Width = 56
$cRho = New-Object System.Windows.Forms.DataGridViewTextBoxColumn
$cRho.Name = 'rho'; $cRho.HeaderText = 'ρ'; $cRho.Width = 86
foreach ($c in @($cName, $cE, $cNu, $cRho)) { [void]$script:gridMat.Columns.Add($c) }
$form.Controls.Add($script:gridMat)

$script:txtCheck = New-Object System.Windows.Forms.TextBox
$script:txtCheck.Location = New-Object System.Drawing.Point(455, 398)
$script:txtCheck.Size = New-Object System.Drawing.Size(348, 106)
$script:txtCheck.Multiline = $true
$script:txtCheck.ReadOnly = $true
$script:txtCheck.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
$script:txtCheck.WordWrap = $true
$script:txtCheck.BackColor = [System.Drawing.Color]::White
$script:txtCheck.Text = '选择 INP 后自动检查材料与各单元组的材料属性'
$form.Controls.Add($script:txtCheck)

$btnApply = New-Object System.Windows.Forms.Button
$btnApply.Text = '确认修改'
$btnApply.Location = New-Object System.Drawing.Point(455, 512)
$btnApply.Size = New-Object System.Drawing.Size(100, 28)
$form.Controls.Add($btnApply)
$lApplyHint = New-Object System.Windows.Forms.Label
$lApplyHint.Text = '改完 E / ν / ρ 后点此写入 INP'
$lApplyHint.Location = New-Object System.Drawing.Point(563, 518)
$lApplyHint.Size = New-Object System.Drawing.Size(240, 22)
$form.Controls.Add($lApplyHint)

$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = '开始计算'
$btnStart.Location = New-Object System.Drawing.Point(450, 660)
$btnStart.Size = New-Object System.Drawing.Size(140, 34)
$form.Controls.Add($btnStart)

# 模型准备：导入 + 单元升阶 + 质量检查（不求解）；检查按钮在准备成功后由灰变亮
$btnPrepare = New-Object System.Windows.Forms.Button
$btnPrepare.Text = '模型准备'
$btnPrepare.Location = New-Object System.Drawing.Point(20, 660)
$btnPrepare.Size = New-Object System.Drawing.Size(110, 34)
$form.Controls.Add($btnPrepare)

$script:btnMeshCheck = New-Object System.Windows.Forms.Button
$script:btnMeshCheck.Text = '单元质量检查'
$script:btnMeshCheck.Location = New-Object System.Drawing.Point(140, 660)
$script:btnMeshCheck.Size = New-Object System.Drawing.Size(150, 34)
$script:btnMeshCheck.Enabled = $false
$form.Controls.Add($script:btnMeshCheck)

# 仅重出报告：不重新求解，用临时目录 CAE-AI_last_run 里的结果与云图重做 PPT
$btnReport = New-Object System.Windows.Forms.Button
$btnReport.Text = '仅重出报告'
$btnReport.Location = New-Object System.Drawing.Point(300, 660)
$btnReport.Size = New-Object System.Drawing.Size(140, 34)
$form.Controls.Add($btnReport)

$btnQuit = New-Object System.Windows.Forms.Button
$btnQuit.Text = '退出'
$btnQuit.Location = New-Object System.Drawing.Point(600, 660)
$btnQuit.Size = New-Object System.Drawing.Size(110, 34)
$btnQuit.Add_Click({ $form.Close() })
$form.Controls.Add($btnQuit)

$status = New-Object System.Windows.Forms.Label
$status.Text = 'CAE-AI：选择 INP → 设置参数 → 开始计算（自动求解并生成报告）'
$status.Location = New-Object System.Drawing.Point(20, 712)
$status.Size = New-Object System.Drawing.Size(760, 40)
$form.Controls.Add($status)

# 刷新材料检查结果，并在底部状态栏给出结论（红=有错误，橙=有警告，绿=通过）
function Update-InpCheck([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path -LiteralPath $path)) {
        $script:txtCheck.Text = '选择 INP 后自动检查材料与各单元组的材料属性'
        $script:gridMat.Rows.Clear()
        return
    }
    try {
        $r = Test-InpMaterials $path
    } catch {
        $script:txtCheck.Text = '材料检查失败：' + $_.Exception.Message
        $script:gridMat.Rows.Clear()
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = '材料检查失败，详见右侧提示'
        Write-LauncherLog ('material check failed: ' + $_.Exception.Message)
        return
    }
    $script:txtCheck.Text = $r.detail
    $script:txtCheck.SelectionStart = 0
    $script:txtCheck.SelectionLength = 0
    # 材料表：E / ν / ρ 可直接编辑；Tag 记录读入时的原值，用于判断是否改过
    $script:gridMat.Rows.Clear()
    foreach ($row in $r.materials) {
        $i = $script:gridMat.Rows.Add()
        $g = $script:gridMat.Rows[$i]
        $g.Cells['name'].Value = [string]$row.name
        $eTxt = ''
        $nuTxt = ''
        $rhoTxt = ''
        if ($null -ne $row.e) { $eTxt = Fmt-Num $row.e }
        if ($null -ne $row.nu) { $nuTxt = Fmt-Num $row.nu }
        if ($row.density) { $rhoTxt = Fmt-Num $row.rho }
        $g.Cells['e'].Value = $eTxt
        $g.Cells['nu'].Value = $nuTxt
        $g.Cells['rho'].Value = $rhoTxt
        foreach ($k in @('e', 'nu', 'rho')) { $g.Cells[$k].Tag = [string]$g.Cells[$k].Value }
    }
    if ($r.errors -gt 0) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = ('材料检查：{0} 个错误、{1} 个警告（详见右侧检查结果）' -f $r.errors, $r.warns)
    } elseif ($r.warns -gt 0) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(196, 110, 0)
        $status.Text = ('材料检查：{0} 个警告，未发现错误（详见右侧）' -f $r.warns)
    } else {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 128, 64)
        $status.Text = '材料检查通过：各单元组的材料均已定义且含密度与刚度'
    }
}

# 把表格中改动过的 E / ν / ρ 写回 INP 的 *ELASTIC / *DENSITY；返回改动处数
# $silent=$true 时不弹提示（开始计算前自动落盘用）
function Apply-MaterialEdits([string]$path, [bool]$silent) {
    if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path -LiteralPath $path)) {
        if (-not $silent) { [void][System.Windows.Forms.MessageBox]::Show('请先选择 INP 文件。', 'CAE-AI') }
        return 0
    }
    [void]$script:gridMat.EndEdit()
    $rows = New-Object System.Collections.ArrayList
    foreach ($g in $script:gridMat.Rows) {
        $nm = [string]$g.Cells['name'].Value
        if ([string]::IsNullOrWhiteSpace($nm)) { continue }
        $vals = @{ e = ''; nu = ''; rho = '' }
        foreach ($pair in @(@('E', 'e'), @('ν', 'nu'), @('ρ', 'rho'))) {
            $cell = $g.Cells[$pair[1]]
            $txt = ([string]$cell.Value).Trim()
            $orig = [string]$cell.Tag
            if ($txt -eq $orig -or $txt -eq '') { continue }
            $d = 0.0
            if (-not [double]::TryParse($txt, [ref]$d)) {
                [void][System.Windows.Forms.MessageBox]::Show(('材料 ' + $nm + ' 的 ' + $pair[0] + ' 不是有效数字：' + $txt), 'CAE-AI')
                Write-LauncherLog ('material apply aborted: invalid number ' + $nm + ' ' + $pair[0] + '=' + $txt)
                return 0
            }
            $vals[$pair[1]] = $txt
        }
        if ($vals['e'] -or $vals['nu'] -or $vals['rho']) {
            [void]$rows.Add(@{ name = $nm; eText = $vals['e']; nuText = $vals['nu']; rhoText = $vals['rho'] })
        }
    }
    if ($rows.Count -eq 0) {
        if (-not $silent) {
            [void][System.Windows.Forms.MessageBox]::Show('没有改动：请先修改表格里的 E / ν / ρ 再确认。', 'CAE-AI')
        }
        return 0
    }
    try {
        $res = Set-InpMaterials $path $rows
    } catch {
        [void][System.Windows.Forms.MessageBox]::Show(('写入 INP 失败：' + $_.Exception.Message), 'CAE-AI')
        Write-LauncherLog ('write material failed: ' + $_.Exception.Message)
        return 0
    }
    Write-LauncherLog ('material apply: changed=' + $res.changed + ' backup=' + $res.backup + ' file=' + $path)
    if ($res.mismatches.Count -gt 0) {
        $bad = [string]::Join("`r`n", [string[]]$res.mismatches)
        if (-not $silent) {
            [void][System.Windows.Forms.MessageBox]::Show(("写入后回读校验不一致：`r`n" + $bad + "`r`n请确认 INP 是否被其它程序占用/只读。"), 'CAE-AI')
        }
        Write-LauncherLog ('material verify failed: ' + $bad)
        return $res.changed
    }
    if (-not $silent) {
        if ($res.changed -gt 0) {
            $msg = ('已写入 {0} 处材料参数（已回读校验）。' -f $res.changed) + "`r`n" + ('原文件备份：' + $res.backup)
            [void][System.Windows.Forms.MessageBox]::Show($msg, 'CAE-AI')
        } else {
            [void][System.Windows.Forms.MessageBox]::Show('未写入任何修改（数值与原文件一致）。', 'CAE-AI')
        }
    }
    return $res.changed
}

$btnApply.Add_Click({
    $inp = $script:txtInp.Text.Trim()
    [void](Apply-MaterialEdits $inp $false)
    Update-InpCheck $inp
})

# ---------------- 模型准备 / 单元质量检查 ----------------
$script:prepResult = $null

function Get-AbqVersionChoice {
    switch ($script:cmbAbq.SelectedIndex) {
        1 { return '2026' }
        2 { return '2025' }
        3 { return '2023' }
    }
    return 'auto'
}

# 读取日志末尾若干行，用于失败时在界面上直接显示原因
function Get-LogTail([string]$path, [int]$n) {
    try {
        if (-not (Test-Path -LiteralPath $path)) { return '' }
        $all = [System.IO.File]::ReadAllLines($path, [System.Text.Encoding]::Default)
        $start = [Math]::Max(0, $all.Count - $n)
        $tail = @()
        for ($i = $start; $i -lt $all.Count; $i++) { $tail += $all[$i] }
        return ($tail -join "`r`n")
    } catch {
        return ''
    }
}

# 导入 INP + 单元升阶 + 网格质量检查（不求解），结果写入 prepare_result.json
function Invoke-ModelPrepare([bool]$silent) {
    $inp = $script:txtInp.Text.Trim()
    if (-not (Test-Path -LiteralPath $inp)) {
        if (-not $silent) { [void][System.Windows.Forms.MessageBox]::Show('请选择存在的 INP 文件。', 'CAE-AI') }
        return $false
    }
    [void](Apply-MaterialEdits $inp $true)
    Update-InpCheck $inp
    $work = $script:txtWork.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($work)) { $work = Split-Path $inp -Parent; $script:txtWork.Text = $work }
    if (-not (Test-Path -LiteralPath $work)) { New-Item -ItemType Directory -Path $work -Force | Out-Null }
    $temp = $script:txtTemp.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($temp)) { $temp = Join-Path $env:TEMP 'CAE-AI'; $script:txtTemp.Text = $temp }
    if (-not (Test-Path -LiteralPath $temp)) { New-Item -ItemType Directory -Path $temp -Force | Out-Null }
    $abqVer = Get-AbqVersionChoice
    $jobPath = Join-Path $work 'job.json'
    $mini = @{ input_inp = $inp; work_dir = $work; temp_dir = $temp; abaqus_version = $abqVer }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($jobPath, ($mini | ConvertTo-Json -Depth 4), $utf8)
    $runBat = Join-Path $ScriptDir 'CAE-AI_run.bat'
    $status.ForeColor = [System.Drawing.Color]::FromArgb(30, 80, 160)
    $status.Text = '模型准备中：导入 INP → 单元升阶 → 网格质量检查，请稍候…'
    $script:btnMeshCheck.Enabled = $false
    $form.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
    [System.Windows.Forms.Application]::DoEvents()
    $exitCode = -1
    $consoleLog = Join-Path $work 'prepare_console.log'
    if (Test-Path -LiteralPath $consoleLog) { Remove-Item -LiteralPath $consoleLog -Force }
    try {
        # 用 cmd 重定向把 bat 与 Abaqus 的全部输出留到 prepare_console.log，便于失败时界面显示原因
        $argLine = '/c ""{0}" "{1}" {2} prepare > "{3}" 2>&1"' -f $runBat, $jobPath, $abqVer, $consoleLog
        $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList $argLine -WorkingDirectory $work `
                -WindowStyle Hidden -Wait -PassThru
        if ($proc) { $exitCode = $proc.ExitCode }
    } catch {
        $status.Text = '模型准备启动失败：' + $_.Exception.Message
        Write-LauncherLog ('prepare failed: ' + $_.Exception.Message)
        return $false
    } finally {
        $form.Cursor = [System.Windows.Forms.Cursors]::Default
    }
    $resPath = Join-Path $work 'prepare_result.json'
    if (-not (Test-Path -LiteralPath $resPath)) {
        $logPath = Join-Path $work 'abaqus_modal_run.log'
        $tail = Get-LogTail $consoleLog 30
        if (-not $tail) { $tail = Get-LogTail $logPath 20 }
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = ('模型准备失败（退出码 {0}）：未生成 prepare_result.json' -f $exitCode)
        $detail = ('模型准备失败（退出码 {0}）。' -f $exitCode) + "`r`n" +
                  '运行输出：' + $consoleLog + "`r`n" + '求解日志：' + $logPath
        if ($tail) { $detail += "`r`n`r`n---- 输出末尾 ----`r`n" + $tail }
        if (-not $silent) { [void][System.Windows.Forms.MessageBox]::Show($detail, 'CAE-AI') }
        Write-LauncherLog ('prepare failed: exit=' + $exitCode + ' no prepare_result.json')
        return $false
    }
    try {
        $script:prepResult = Get-Content -LiteralPath $resPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        $status.Text = '模型准备结果读取失败：' + $_.Exception.Message
        return $false
    }
    if (-not $script:prepResult.ok) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = '模型准备失败：' + [string]$script:prepResult.message
        if (-not $silent) {
            $msg = '模型准备失败：' + [string]$script:prepResult.message
            $tail = Get-LogTail (Join-Path $work 'abaqus_modal_run.log') 20
            if ($tail) { $msg += "`r`n`r`n---- 日志末尾 ----`r`n" + $tail }
            [void][System.Windows.Forms.MessageBox]::Show($msg, 'CAE-AI')
        }
        Write-LauncherLog ('prepare failed: ' + [string]$script:prepResult.message)
        return $false
    }
    $script:btnMeshCheck.Enabled = $true
    $q = $script:prepResult.quality
    $defTotal = 0
    if ($q.defects) { $defTotal = [int]$q.defects.total }
    $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 128, 64)
    $status.Text = ('模型准备完成：单元 {0} 个，质量超限 {1} 个，错误单元 {2} 个（点「单元质量检查」查看）' -f $q.elements, $q.over_limit, $defTotal)
    Write-LauncherLog ('prepare ok: elements=' + $q.elements + ' defects=' + $defTotal)
    return $true
}

# 展示质量检查结果
function Show-MeshQualityWindow {
    if (-not $script:prepResult -or -not $script:prepResult.ok) {
        [void][System.Windows.Forms.MessageBox]::Show('请先点「模型准备」完成导入与单元升阶。', 'CAE-AI')
        return
    }
    $q = $script:prepResult.quality
    $defs = $q.defects
    $dtotal = 0
    if ($defs) { $dtotal = [int]$defs.total }

    $f = New-Object System.Windows.Forms.Form
    $f.Text = '单元质量检查结果'
    $f.Size = New-Object System.Drawing.Size(780, 560)
    $f.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterParent
    $f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $f.MaximizeBox = $false
    $f.MinimizeBox = $false
    $box = New-Object System.Windows.Forms.TextBox
    $box.Location = New-Object System.Drawing.Point(14, 12)
    $box.Size = New-Object System.Drawing.Size(738, 440)
    $box.Multiline = $true
    $box.ReadOnly = $true
    $box.ScrollBars = [System.Windows.Forms.ScrollBars]::Both
    $box.WordWrap = $false
    $box.Font = New-Object System.Drawing.Font('Consolas', 9)
    $f.Controls.Add($box)

    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine(('单元总数：{0}    质量超限：{1}    优秀：{2}' -f $q.elements, $q.over_limit, $q.excellent))
    [void]$sb.AppendLine('')
    foreach ($p in $q.parts) {
        [void]$sb.AppendLine(('== 部件 {0}  {1}  单元 {2}' -f $p.part, $p.element_type, $p.elements))
        [void]$sb.AppendLine(('   纵横比 max {0} / 平均 {1}    Jacobian min {2}    歪斜度 max {3}' -f $p.aspect_max, $p.aspect_mean, $p.jac_min, $p.skew_max))
        if ($null -ne $p.warp_max) {
            [void]$sb.AppendLine(('   内角 {0}°~{1}°    翘曲 max {2}°' -f $p.angle_min, $p.angle_max, $p.warp_max))
        } else {
            [void]$sb.AppendLine(('   内角 {0}°~{1}°' -f $p.angle_min, $p.angle_max))
        }
        [void]$sb.AppendLine(('   合格 {0} 个，优秀 {1} 个，错误单元 {2} 个' -f ([int]$p.elements - [int]$p.over_limit), $p.excellent, $p.defect_count))
        [void]$sb.AppendLine('')
    }
    $names = @{ negative_jacobian = '负体积/负雅可比'; zero_volume = '零体积'; duplicate_node = '重复节点'; duplicate_element = '重叠/重复单元' }
    if ($dtotal -gt 0) {
        [void]$sb.AppendLine(('== 错误单元 {0} 个（负体积/负雅可比、零体积、重复节点、重叠单元）' -f $dtotal))
        foreach ($it in $defs.items) {
            $tn = @()
            foreach ($tt in $it.types) { $tn += [string]$names[[string]$tt] }
            [void]$sb.AppendLine(('   部件 {0}  单元 {1}  [{2}]' -f $it.part, $it.label, ($tn -join '/')))
        }
    } else {
        [void]$sb.AppendLine('未发现错误单元。')
    }
    $box.Text = $sb.ToString()

    $btnDel = New-Object System.Windows.Forms.Button
    $btnDel.Text = '删除错误单元'
    $btnDel.Location = New-Object System.Drawing.Point(14, 466)
    $btnDel.Size = New-Object System.Drawing.Size(150, 30)
    $btnDel.Enabled = ($dtotal -gt 0)
    $f.Controls.Add($btnDel)
    $btnDel.Add_Click({
        $ans = [System.Windows.Forms.MessageBox]::Show(
            ('将删除 {0} 个错误单元并写入 INP（首次自动备份 .caeai-bak），是否继续？' -f $dtotal),
            'CAE-AI', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
        if ($ans -ne [System.Windows.Forms.DialogResult]::Yes) { return }
        $n = Remove-InpElements $script:txtInp.Text.Trim() $defs.items
        if ($n -eq -1) {
            [void][System.Windows.Forms.MessageBox]::Show('该模型的单元组使用 *ELSET, GENERATE 定义，无法自动删除，请手动处理。', 'CAE-AI')
            return
        }
        if ($n -le 0) {
            [void][System.Windows.Forms.MessageBox]::Show('未删除任何单元（INP 可能已被修改，请重新「模型准备」）。', 'CAE-AI')
            return
        }
        $f.Close()
        [void][System.Windows.Forms.MessageBox]::Show(('已删除 {0} 个错误单元，正在重新检查…' -f $n), 'CAE-AI')
        if (Invoke-ModelPrepare $true) { Show-MeshQualityWindow }
    })

    $btnClose = New-Object System.Windows.Forms.Button
    $btnClose.Text = '关闭'
    $btnClose.Location = New-Object System.Drawing.Point(650, 466)
    $btnClose.Size = New-Object System.Drawing.Size(100, 30)
    $f.Controls.Add($btnClose)
    $btnClose.Add_Click({ $f.Close() })
    [void]$f.ShowDialog($form)
}

# 从 INP 中删除指定部件/编号的错误单元，并清理 *ELSET 引用。
# 返回：>0 删除数量；0 未找到；-1 单元组用 *ELSET, GENERATE 覆盖待删单元，拒绝执行。
function Remove-InpElements([string]$path, $items) {
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($l in (Read-InpLines $path)) { $lines.Add($l) }
    $byPart = @{}
    $all = New-Object 'System.Collections.Generic.HashSet[int]'
    foreach ($it in $items) {
        $lb = 0
        if (-not [int]::TryParse([string]$it.label, [ref]$lb) -or $lb -le 0) { continue }
        $pn = [string]$it.part
        if (-not $byPart.ContainsKey($pn)) { $byPart[$pn] = New-Object 'System.Collections.Generic.HashSet[int]' }
        [void]$byPart[$pn].Add($lb)
        [void]$all.Add($lb)
    }
    if ($all.Count -eq 0) { return 0 }
    $hasPart = $false
    foreach ($l in $lines) { if ($l.Trim().ToLower().StartsWith('*part')) { $hasPart = $true; break } }
    # *ELSET, GENERATE 覆盖待删单元时无法安全改写，直接拒绝
    $curKwPre = ''
    $isGen = $false
    foreach ($l in $lines) {
        $t = $l.Trim()
        if ($t.StartsWith('*') -and -not $t.StartsWith('**')) {
            $curKwPre = $t.Substring(1).Split(',')[0].Trim().ToUpper()
            $isGen = ($curKwPre -eq 'ELSET' -and $t.ToLower().Contains('generate'))
            continue
        }
        if ($t -eq '' -or $t.StartsWith('**')) { continue }
        if ($curKwPre -eq 'ELSET' -and $isGen) {
            $f = $t.Split(',')
            if ($f.Count -ge 2) {
                $a = 0; $b = 0; $inc = 1
                [void][int]::TryParse($f[0].Trim(), [ref]$a)
                [void][int]::TryParse($f[1].Trim(), [ref]$b)
                if ($f.Count -ge 3) { [void][int]::TryParse($f[2].Trim(), [ref]$inc) }
                if ($inc -le 0) { $inc = 1 }
                foreach ($lab in $all) {
                    if ($lab -ge $a -and $lab -le $b -and (($lab - $a) % $inc) -eq 0) { return -1 }
                }
            }
        }
    }
    $out = New-Object System.Collections.ArrayList
    $curPart = ''
    $curKw = ''
    $deleted = 0
    $skipCont = $false
    foreach ($line in $lines) {
        $t = $line.Trim()
        if ($t.StartsWith('**')) { [void]$out.Add($line); $skipCont = $false; continue }
        if ($t.StartsWith('*')) {
            $kw = $t.Substring(1).Split(',')[0].Trim().ToUpper()
            $m = [regex]::Match($t, '(?i)^\*part\s*,\s*name\s*=\s*([^,]+)')
            if ($m.Success) { $curPart = $m.Groups[1].Value.Trim() }
            elseif ($kw -eq 'END PART') { $curPart = '' }
            $curKw = $kw
            $skipCont = $false
            [void]$out.Add($line)
            continue
        }
        if ($t -eq '') { [void]$out.Add($line); continue }
        $set = $null
        if ($hasPart) { if ($byPart.ContainsKey($curPart)) { $set = $byPart[$curPart] } }
        else { $set = $all }
        # 被删单元的长连接续行（上一行以逗号结尾）
        if ($curKw -eq 'ELEMENT' -and $skipCont) {
            $skipCont = $t.EndsWith(',')
            continue
        }
        if ($null -ne $set -and $curKw -eq 'ELEMENT') {
            $lab = 0
            $tok = $t.Split(',')[0].Trim()
            if ([int]::TryParse($tok, [ref]$lab) -and $set.Contains($lab)) {
                $deleted++
                $skipCont = $t.EndsWith(',')
                continue
            }
            [void]$out.Add($line)
            continue
        }
        if ($null -ne $set -and $curKw -eq 'ELSET') {
            $parts = $line.Split(',')
            $kept = New-Object System.Collections.ArrayList
            $removed = $false
            foreach ($p in $parts) {
                $lab = 0
                if ([int]::TryParse($p.Trim(), [ref]$lab) -and $set.Contains($lab)) { $removed = $true; continue }
                [void]$kept.Add($p)
            }
            if ($removed) {
                $joined = ([string[]]$kept.ToArray()) -join ','
                if ($joined.Trim() -ne '') { [void]$out.Add($joined) }
                continue
            }
        }
        [void]$out.Add($line)
    }
    if ($deleted -le 0) { return 0 }
    $bak = $path + '.caeai-bak'
    if (-not (Test-Path -LiteralPath $bak)) { [System.IO.File]::Copy($path, $bak) }
    [System.IO.File]::WriteAllLines($path, $out.ToArray(), (Get-InpEncoding $path))
    Write-LauncherLog ('elements deleted: ' + $deleted + ' file=' + $path)
    return $deleted
}

function Wait-UiDone($Proc, $TimeoutMinutes = 0) {
    # 等待子进程结束，同时持续刷新界面；超过 TimeoutMinutes 强制结束（防 CAE noGUI 导图后挂起导致界面永久卡住）
    if ($null -eq $Proc) { return -1 }
    $start = Get-Date
    while ($true) {
        try { if ($Proc.HasExited) { break } } catch { break }
        if ($TimeoutMinutes -gt 0) {
            $elapsed = ((Get-Date) - $start).TotalMinutes
            if ($elapsed -ge $TimeoutMinutes) {
                try {
                    Write-LauncherLog ('[WARN] watchdog timeout after ' + [math]::Round($elapsed,1) + ' min, killing pid=' + $Proc.Id)
                    & taskkill /PID $Proc.Id /T /F 2>&1 | Out-Null
                } catch { }
                return -99
            }
        }
        [System.Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 200
    }
    try { $ec = $Proc.ExitCode } catch { return -1 }
    if ($null -eq $ec) { return -1 }
    return [int]$ec
}

$btnPrepare.Add_Click({
    if (Invoke-ModelPrepare $false) { Show-MeshQualityWindow }
})

$script:btnMeshCheck.Add_Click({ Show-MeshQualityWindow })


$btnStart.Add_Click({
    # 待计算队列：按「计算队列」里的顺序逐个串行计算
    # 先把面板上正在显示的那个 INP 的参数存回队列
    Save-QueueSettings
    $queue = @()
    foreach ($it in $script:lstQueue.Items) { $queue += [string]$it }
    $one = $script:txtInp.Text.Trim()
    if ($queue.Count -eq 0) {
        if (-not [string]::IsNullOrWhiteSpace($one)) { $queue = @($one) }
    } elseif (-not ($queue -contains $one)) {
        # 文本框被手工改成别的路径：只算这一个
        if (-not [string]::IsNullOrWhiteSpace($one)) { $queue = @($one) }
    }
    if ($queue.Count -eq 0) {
        [System.Windows.Forms.MessageBox]::Show('请选择存在的 INP 文件。', 'CAE-AI')
        return
    }
    foreach ($p in $queue) {
        if (-not (Test-Path -LiteralPath $p)) {
            [System.Windows.Forms.MessageBox]::Show("INP 文件不存在：`r`n$p", 'CAE-AI')
            return
        }
    }
    $tpl = $script:txtTpl.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($tpl) -or -not (Test-Path -LiteralPath $tpl)) {
        [System.Windows.Forms.MessageBox]::Show('请选择存在的报告模板 (.pptx)。', 'CAE-AI')
        return
    }
    # 临时目录：留空则用 %TEMP%\CAE-AI；确定后记忆为默认值
    $temp = $script:txtTemp.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($temp)) {
        $temp = Join-Path $env:TEMP 'CAE-AI'
        $script:txtTemp.Text = $temp
    }
    if (-not (Test-Path -LiteralPath $temp)) {
        New-Item -ItemType Directory -Path $temp -Force | Out-Null
    }
    Save-Settings $temp $script:txtTpl.Text.Trim() `
        $script:txtAnalyst.Text.Trim() $script:txtDesigner.Text.Trim() `
        $script:txtReviewer.Text.Trim()
    $cpus = 0
    if (-not [int]::TryParse($script:txtCpu.Text.Trim(), [ref]$cpus) -or $cpus -lt 1 -or $cpus -gt 256) {
        [System.Windows.Forms.MessageBox]::Show('CPU 核数需为 1~256 的整数。', 'CAE-AI')
        return
    }
    $mem = 0
    if (-not [int]::TryParse($script:txtMem.Text.Trim(), [ref]$mem) -or $mem -lt 0) {
        [System.Windows.Forms.MessageBox]::Show('内存需为 0 或正整数 (GB)。', 'CAE-AI')
        return
    }
    $modes = 0
    if (-not [int]::TryParse($script:txtModes.Text.Trim(), [ref]$modes) -or $modes -lt 1 -or $modes -gt 200) {
        [System.Windows.Forms.MessageBox]::Show('模态阶数需为 1~200 的整数。', 'CAE-AI')
        return
    }
    $filter = 0.0
    if (-not [double]::TryParse($script:txtFilter.Text.Trim(), [ref]$filter) -or $filter -lt 0) {
        [System.Windows.Forms.MessageBox]::Show('过滤下限需为非负数字。', 'CAE-AI')
        return
    }
    $targetText = $script:txtTarget.Text.Trim()
    if (-not [string]::IsNullOrWhiteSpace($targetText)) {
        $target = 0.0
        if (-not [double]::TryParse($targetText, [ref]$target) -or $target -le 0) {
            [System.Windows.Forms.MessageBox]::Show('一阶目标频率需为正数，留空表示不判定。', 'CAE-AI')
            return
        }
    }

    # Abaqus 版本：自动或指定版本（传给 CAE-AI_run.bat 优先使用对应 abqYYYY.bat）
    $abqVer = 'auto'
    switch ($script:cmbAbq.SelectedIndex) {
        1 { $abqVer = '2026' }
        2 { $abqVer = '2025' }
        3 { $abqVer = '2023' }
    }
    # 生成一个临时启动批处理再执行：避免手工拼引号导致 cmd 报
    # “文件名、目录名或卷标语法不正确”，也能正确处理含空格/中文的路径
    $runBat = Join-Path $ScriptDir 'CAE-AI_run.bat'
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    # 当前显示的那个 INP 的表格改动先写回文件
    if ($script:curQueuePath) { [void](Apply-MaterialEdits $script:curQueuePath $true) }
    $btnStart.Enabled = $false
    $failList = New-Object System.Collections.ArrayList
    for ($qi = 0; $qi -lt $queue.Count; $qi++) {
        $inp = $queue[$qi]
        $tag = '第 {0}/{1} 个：{2}' -f ($qi + 1), $queue.Count, (Split-Path $inp -Leaf)

        # 每个 INP 用自己保存的面板参数（切换队列项即可分别设置）
        $st = $null
        if ($script:qSettings.ContainsKey($inp)) { $st = $script:qSettings[$inp] }
        if ($null -eq $st) { $st = Get-PanelSettings }
        $iCpu = 32
        if (-not [int]::TryParse([string]$st.cpus, [ref]$iCpu) -or $iCpu -lt 1 -or $iCpu -gt 256) { $iCpu = 32 }
        $iMem = 0
        if (-not [int]::TryParse([string]$st.mem, [ref]$iMem) -or $iMem -lt 0) { $iMem = 0 }
        $iModes = 12
        if (-not [int]::TryParse([string]$st.modes, [ref]$iModes) -or $iModes -lt 1 -or $iModes -gt 200) { $iModes = 12 }
        $iFilter = 1.0
        if (-not [double]::TryParse([string]$st.filter, [ref]$iFilter) -or $iFilter -lt 0) { $iFilter = 1.0 }
        $iTarget = [string]$st.target
        $iAnalysis = [string]$st.analysis
        if ($iAnalysis -ne 'constrained') { $iAnalysis = 'free' }

        # 面板切到正在计算的那个 INP，状态栏与材料表跟着走
        for ($k = 0; $k -lt $script:lstQueue.Items.Count; $k++) {
            if ([string]$script:lstQueue.Items[$k] -eq $inp) {
                if ($script:lstQueue.SelectedIndex -ne $k) { $script:lstQueue.SelectedIndex = $k }
                break
            }
        }
        $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 80, 160)
        $status.Text = $tag + ' 准备中...'
        $status.Refresh()
        [System.Windows.Forms.Application]::DoEvents()

        # 工作目录：多个排队时各自用 INP 所在目录，避免互相覆盖结果
        $work = Split-Path $inp -Parent
        if ($queue.Count -eq 1) {
            $w1 = $script:txtWork.Text.Trim()
            if (-not [string]::IsNullOrWhiteSpace($w1)) { $work = $w1 }
        }
        if (-not (Test-Path -LiteralPath $work)) {
            New-Item -ItemType Directory -Path $work -Force | Out-Null
        }

        $job = Build-Job -Inp $inp -WorkDir $work -Template $tpl -Cpus $iCpu -MemGb $iMem `
            -Modes $iModes -Filter $iFilter -Project ([string]$st.project) `
            -Analyst ([string]$st.analyst) -Designer ([string]$st.designer) `
            -Reviewer ([string]$st.reviewer) -Date ([string]$st.date) `
            -Version ([string]$st.version) -Target $iTarget -AnalysisType $iAnalysis `
            -TempDir $temp -Customer ([string]$st.customer) `
            -Product ([string]$st.product) -AbqVersion $abqVer

        # 同名检测：ODB/报告已存在时由操作者决定 覆盖 / 另存 / 取消
        $job = Resolve-OutputConflict -Job $job -WorkDir $work
        if ($null -eq $job) {
            [void]$failList.Add((Split-Path $inp -Leaf) + '（同名冲突，已取消）')
            continue
        }

        $jobPath = Join-Path $work 'job.json'
        $json = $job | ConvertTo-Json -Depth 6
        [System.IO.File]::WriteAllText($jobPath, $json, $utf8)
        # 参数落地记录：这一次到底用了哪个 INP、哪套参数，便于逐条核对
        Write-LauncherLog ('queue {0}/{1} inp={2} job={3} work={4} analysis={5} modes={6} filter={7} target={8} designer={9} version={10}' -f `
            ($qi + 1), $queue.Count, (Split-Path $inp -Leaf), $job.job.name, $work, `
            $iAnalysis, $iModes, $iFilter, $iTarget, ([string]$st.designer), ([string]$st.version))

        # 记下旧报告时间，用于判断本次是否真的出了新报告
        $repPath = [string]$job.report.output
        $repBefore = $null
        if (Test-Path -LiteralPath $repPath) { $repBefore = (Get-Item -LiteralPath $repPath).LastWriteTimeUtc }

        $launchBat = Join-Path $work '_cae_ai_run.bat'
        # 第 4 个参数 nopause：批处理完成后不等待按键，队列才能自动继续
        $lines = "@echo off`r`ncall `"$runBat`" `"$jobPath`" `"$abqVer`" solve nopause`r`n"
        [System.IO.File]::WriteAllText($launchBat, $lines, [System.Text.Encoding]::Default)
        $status.Text = $tag + ' 求解中（已打开 Abaqus 命令行窗口）...'
        $status.Refresh()
        [System.Windows.Forms.Application]::DoEvents()
        $proc = Start-Process -FilePath $launchBat -PassThru
        $tm = 0
        if (-not [int]::TryParse([string]$job.job.timeout_minutes, [ref]$tm)) { $tm = 0 }
        if ($tm -gt 0) { $tm += 60 } else { $tm = 1440 }
        $rc = Wait-UiDone $proc $tm

        $ok = ($rc -eq 0)
        if (-not $ok) {
            # 退出码不可靠时，以「报告是否被重新写出」兜底判断
            $repAfter = $null
            if (Test-Path -LiteralPath $repPath) { $repAfter = (Get-Item -LiteralPath $repPath).LastWriteTimeUtc }
            if ($null -ne $repAfter -and $repAfter -ne $repBefore) { $ok = $true }
        }
        if (-not $ok) { [void]$failList.Add((Split-Path $inp -Leaf) + ('（退出码 {0}）' -f $rc)) }
        Write-LauncherLog ('queue item done: ' + (Split-Path $inp -Leaf) + ' rc=' + $rc + ' ok=' + $ok)
    }
    $btnStart.Enabled = $true
    $okCount = $queue.Count - $failList.Count
    if ($failList.Count -eq 0) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 128, 64)
        $status.Text = ('全部完成：{0}/{1} 个成功，结果在各 INP 目录下。' -f $okCount, $queue.Count)
        [System.Windows.Forms.MessageBox]::Show(
            ('全部完成：{0} 个任务成功。' -f $okCount), 'CAE-AI')
    } else {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = ('完成 {0}/{1} 个，失败 {2} 个。' -f $okCount, $queue.Count, $failList.Count)
        [System.Windows.Forms.MessageBox]::Show(
            ('成功 {0} 个，失败 {1} 个：' -f $okCount, $failList.Count) + "`r`n" + ($failList -join "`r`n"),
            'CAE-AI 批量结果',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning)
    }
})

$btnReport.Add_Click({
    # 仅重出报告：用工作目录里的 ODB 重新导出云图并重做 PPT，不重新求解；
    # 报告里的项目信息（客户/项目/版本/日期/判据等）一律取界面上现在的值。
    $inp = $script:txtInp.Text.Trim()
    $work = $script:txtWork.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($work)) {
        if ([string]::IsNullOrWhiteSpace($inp)) {
            [System.Windows.Forms.MessageBox]::Show(
                '请先选择 INP（用于定位工作目录），或直接填写工作目录。', 'CAE-AI')
            return
        }
        $work = Split-Path $inp -Parent
    }
    $temp = $script:txtTemp.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($temp)) { $temp = Join-Path $env:TEMP 'CAE-AI' }
    $dbg = Join-Path $temp 'CAE-AI_last_run'
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    try {
        if (-not (Test-Path -LiteralPath $work)) {
            New-Item -ItemType Directory -Path $work -Force | Out-Null
        }
        # 1) 结果 JSON：优先工作目录，缺了从上次备份补；但结果必须属于当前 INP（防张冠李戴）
        $resPath = Join-Path $work 'abaqus_result.json'
        if (-not (Test-Path -LiteralPath $resPath)) {
            $resBak = Join-Path $dbg 'abaqus_result.json'
            if (-not (Test-Path -LiteralPath $resBak)) {
                [System.Windows.Forms.MessageBox]::Show(
                    ("工作目录里没有 abaqus_result.json，也没有上次备份，无法重出报告：`r`n$work"), 'CAE-AI')
                return
            }
            $bakObj = [System.IO.File]::ReadAllText($resBak, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            if (-not (Test-SameInp $inp ([string]$bakObj.input_inp))) {
                [System.Windows.Forms.MessageBox]::Show(
                    ("上次备份的求解结果属于另一个项目，不能用于当前 INP：`r`n  备份结果：{0}`r`n  当前 INP：{1}`r`n请先对当前项目执行「开始计算」。" -f $bakObj.input_inp, $inp), 'CAE-AI')
                return
            }
            [System.IO.File]::Copy($resBak, $resPath, $true)
        }
        $resObj = [System.IO.File]::ReadAllText($resPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if (-not (Test-SameInp $inp ([string]$resObj.input_inp))) {
            [System.Windows.Forms.MessageBox]::Show(
                ("工作目录里的求解结果属于另一个项目，拒绝重出报告：`r`n  结果来自：{0}`r`n  当前 INP：{1}`r`n请更换工作目录，或先对当前项目执行「开始计算」。" -f $resObj.input_inp, $inp), 'CAE-AI')
            return
        }
        # 作业名沿用该结果自己的名字（已通过 INP 一致性校验），ODB / 云图都按它过滤
        $jobName = [string]$resObj.job_name
        # 2) 云图/拼接图：只补本项目（jobName 前缀）的，避免带进其它项目的图
        if (Test-Path -LiteralPath $dbg) {
            Get-ChildItem -LiteralPath $dbg -Filter '*.png' -File | ForEach-Object {
                if ($jobName -and -not $_.Name.StartsWith($jobName)) { return }
                $dst = Join-Path $work $_.Name
                if (-not (Test-Path -LiteralPath $dst)) { [System.IO.File]::Copy($_.FullName, $dst, $true) }
            }
            $ccBak = Join-Path $dbg 'mode_compose.json'
            if ((Test-Path -LiteralPath $ccBak) -and
                -not (Test-Path -LiteralPath (Join-Path $work 'mode_compose.json'))) {
                [System.IO.File]::Copy($ccBak, (Join-Path $work 'mode_compose.json'), $true)
            }
        }
        # 3) 本项目既没有 ODB 也没有云图时先提示，避免出一份只有模板图的报告
        $odbPath = ''
        if ($jobName) { $odbPath = Join-Path $work ($jobName + '.odb') }
        $hasPng = $false
        if ($jobName) {
            $hasPng = @(Get-ChildItem -LiteralPath $work -Filter ($jobName + '*.png') -File -ErrorAction SilentlyContinue).Count -gt 0
        }
        if (-not ($odbPath -and (Test-Path -LiteralPath $odbPath)) -and -not $hasPng) {
            [System.Windows.Forms.MessageBox]::Show(
                ("本项目在工作目录里既没有 ODB，也没有云图，无法仅重出报告：`r`n$work`r`n请先执行「开始计算」。"), 'CAE-AI')
            return
        }
        # 4) job.json 按界面现在的项目信息重建（备份里的 job.json 是上次计算时的旧信息）
        $backupJob = $null
        $bj = Join-Path $dbg 'job.json'
        if (Test-Path -LiteralPath $bj) {
            try {
                $backupJob = [System.IO.File]::ReadAllText($bj, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            } catch { }
        }
        if (-not (Test-Path -LiteralPath $inp)) {
            if ($backupJob) { $inp = [string]$backupJob.input_inp }
            if (-not (Test-Path -LiteralPath $inp)) { $inp = [string]$resObj.input_inp }
        }
        $tpl = $script:txtTpl.Text.Trim()
        if ([string]::IsNullOrWhiteSpace($tpl) -and $backupJob) { $tpl = [string]$backupJob.report.template }
        if ([string]::IsNullOrWhiteSpace($tpl) -or -not (Test-Path -LiteralPath $tpl)) {
            [System.Windows.Forms.MessageBox]::Show('请选择存在的报告模板 (.pptx)。', 'CAE-AI')
            return
        }
        $modesN = 12
        if (-not [int]::TryParse($script:txtModes.Text.Trim(), [ref]$modesN) -or $modesN -lt 1) { $modesN = 12 }
        $filtN = 1.0
        if (-not [double]::TryParse($script:txtFilter.Text.Trim(), [ref]$filtN) -or $filtN -lt 0) { $filtN = 1.0 }
        $analysisType = 'free'
        if ($script:rbConst.Checked) { $analysisType = 'constrained' }
        $job = Build-Job -Inp $inp -WorkDir $work -Template $tpl -Cpus 0 -MemGb 0 `
            -Modes $modesN -Filter $filtN -Project $script:txtProj.Text.Trim() `
            -Analyst $script:txtAnalyst.Text.Trim() -Designer $script:txtDesigner.Text.Trim() `
            -Reviewer $script:txtReviewer.Text.Trim() -Date $script:txtDate.Text.Trim() `
            -Version $script:txtVersion.Text.Trim() -Target $script:txtTarget.Text.Trim() `
            -AnalysisType $analysisType -TempDir $temp `
            -Customer $script:txtCustomer.Text.Trim() -Product $script:txtProduct.Text.Trim()
        # 作业名沿用上次求解的名字，找 ODB / 清理时才能对上
        if ($jobName) { $job.job.name = $jobName }
        $jobPath = Join-Path $work 'job.json'
        [System.IO.File]::WriteAllText($jobPath, ($job | ConvertTo-Json -Depth 6), $utf8)
        # 记下旧报告时间：命令行窗口被手动关掉时退出码不可信，用报告是否更新来判断
        $repPath = [string]$job.report.output
        $repAlt = ''
        if ($repPath) {
            $repAlt = [System.IO.Path]::ChangeExtension($repPath, $null) + '_new.pptx'
        }
        $repBefore = $null
        if ($repPath -and (Test-Path -LiteralPath $repPath)) {
            $repBefore = (Get-Item -LiteralPath $repPath).LastWriteTimeUtc
        }
    } catch {
        [System.Windows.Forms.MessageBox]::Show(
            ('准备重出报告失败：' + $_.Exception.Message), 'CAE-AI')
        return
    }

    $runBat = Join-Path $ScriptDir 'CAE-AI_run.bat'
    $abqVer = 'auto'
    if ($script:cmbAbq.SelectedIndex -eq 1) { $abqVer = '2026' }
    elseif ($script:cmbAbq.SelectedIndex -eq 2) { $abqVer = '2025' }
    elseif ($script:cmbAbq.SelectedIndex -eq 3) { $abqVer = '2023' }
    $launchBat = Join-Path $work '_cae_ai_report.bat'
    $lines = "@echo off`r`ncall `"$runBat`" `"$jobPath`" `"$abqVer`" report`r`n"
    [System.IO.File]::WriteAllText($launchBat, $lines, [System.Text.Encoding]::Default)
    $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 80, 160)
    $status.Text = '仅重出报告：正在按现有 ODB 重新导出云图并生成报告...'
    $status.Refresh()
    [System.Windows.Forms.Application]::DoEvents()
    $proc = Start-Process -FilePath $launchBat -PassThru
    $rc = Wait-UiDone $proc 120
    $ok = ($rc -eq 0)
    if (-not $ok) {
        # 退出码不可信（例如把命令行窗口直接点关闭）：报告确实被重写就算成功
        foreach ($rp in @($repPath, $repAlt)) {
            if ([string]::IsNullOrWhiteSpace($rp) -or -not (Test-Path -LiteralPath $rp)) { continue }
            if ((Get-Item -LiteralPath $rp).LastWriteTimeUtc -ne $repBefore) { $ok = $true; break }
        }
    }
    # 云图是否真的重导：abaqus_modal.py 会在工作目录写 _cloud_export.txt
    $tracePath = Join-Path $work '_cloud_export.txt'
    $traceTxt = ''
    if (Test-Path -LiteralPath $tracePath) {
        try {
            $traceTxt = [System.IO.File]::ReadAllText($tracePath, [System.Text.Encoding]::UTF8).Trim()
        } catch { $traceTxt = '' }
    }
    $traceFlag = 'none'
    if (-not [string]::IsNullOrWhiteSpace($traceTxt)) { $traceFlag = 'yes' }
    Write-LauncherLog ('report only done: rc=' + $rc + ' ok=' + $ok + ' cloud=' + $traceFlag + ' report=' + $repPath)
    if ($ok) {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(0, 128, 64)
        $status.Text = '报告已重出（未重新求解），见工作目录。'
    } else {
        $status.ForeColor = [System.Drawing.Color]::FromArgb(192, 0, 0)
        $status.Text = ('重出报告失败（退出码 {0}），见命令行窗口提示。' -f $rc)
    }
    # 没有云图重导记录就明确告知，避免"图没变却显示成功"
    if (-not $traceTxt) {
        [System.Windows.Forms.MessageBox]::Show(
            ("未检测到云图重导记录，报告里的图仍是旧的。`r`n`r`n" +
             "说明出图这一步没有真正执行。请查看工作目录下的`r`n" +
             "abaqus_modal_run.log，以及命令行窗口里的提示。"),
            'CAE-AI 仅重出报告')
    } elseif (-not $ok) {
        [System.Windows.Forms.MessageBox]::Show(
            ("报告未重建，云图导出记录如下：`r`n`r`n" + $traceTxt),
            'CAE-AI 仅重出报告')
    }
})

$form.Add_Shown({ $form.Activate() })

if ($SelfTest) {
    Write-Output ('SELFTEST OK controls=' + $form.Controls.Count)
    exit 0
}

Write-LauncherLog 'form ready, showing gui'
[void]$form.ShowDialog()
Write-LauncherLog 'gui closed'
