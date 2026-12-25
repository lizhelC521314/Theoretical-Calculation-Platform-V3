# compose_modes.ps1 - stitch legend (1) + model (2) into one cropped PNG per mode.
# usage: powershell -NoProfile -ExecutionPolicy Bypass -File compose_modes.ps1 -Job <job.json>
# Reads work_dir/abaqus_result.json, writes work_dir/_cae_ai_mode<mode>.png
# and work_dir/mode_compose.json (file + dx/dy/w/h in cm) for extract_report.py.
param([Parameter(Mandatory = $true)][string]$Job)

$ErrorActionPreference = 'Stop'

$cs = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace CAEAiImg
{
    public static class Composer
    {
        public static string Compose(string legendPath, string modelPath,
            double lw, double lh, double mw, double mh, double hKeep, string outPath)
        {
            const double dpi = 200.0;
            Bitmap lg = new Bitmap(legendPath);
            Bitmap md = new Bitmap(modelPath);
            try
            {
                int cropW = Math.Max(1, (int)Math.Round(lg.Width * 0.25));
                int cropH = Math.Max(1, (int)Math.Round(lg.Height * hKeep));
                double topOff = (lh - mh) / 2.0 + 0.5;
                double yTop = Math.Min(0.0, topOff);
                double yBot = Math.Max(lh, topOff + mh);
                int W = Math.Max(1, (int)Math.Round((lw + mw) * dpi));
                int H = Math.Max(1, (int)Math.Round((yBot - yTop) * dpi));
                Bitmap canvas = new Bitmap(W, H, PixelFormat.Format24bppRgb);
                try
                {
                    using (Graphics g = Graphics.FromImage(canvas))
                    {
                        g.Clear(Color.White);
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        Rectangle dLg = new Rectangle(0, (int)Math.Round(-yTop * dpi),
                            (int)Math.Round(lw * dpi), (int)Math.Round(lh * dpi));
                        g.DrawImage(lg, dLg, 0, 0, cropW, cropH, GraphicsUnit.Pixel);
                        Rectangle dMd = new Rectangle((int)Math.Round(lw * dpi),
                            (int)Math.Round((topOff - yTop) * dpi),
                            (int)Math.Round(mw * dpi), (int)Math.Round(mh * dpi));
                        g.DrawImage(md, dMd);
                    }
                    Rectangle box = NonWhiteBounds(canvas, 250);
                    if (box.Width <= 0 || box.Height <= 0) box = new Rectangle(0, 0, W, H);
                    using (Bitmap cropped = canvas.Clone(box, PixelFormat.Format24bppRgb))
                    {
                        cropped.Save(outPath, ImageFormat.Png);
                    }
                    double dx = box.X / dpi;
                    double dy = yTop + box.Y / dpi;
                    double w = box.Width / dpi;
                    double h = box.Height / dpi;
                    return string.Format(System.Globalization.CultureInfo.InvariantCulture,
                        "{0:F4};{1:F4};{2:F4};{3:F4}", dx, dy, w, h);
                }
                finally { canvas.Dispose(); }
            }
            finally { lg.Dispose(); md.Dispose(); }
        }

        static Rectangle NonWhiteBounds(Bitmap bmp, int thr)
        {
            int W = bmp.Width, H = bmp.Height;
            BitmapData bd = bmp.LockBits(new Rectangle(0, 0, W, H),
                ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            int minX = W, minY = H, maxX = -1, maxY = -1;
            try
            {
                int stride = bd.Stride;
                byte[] buf = new byte[stride * H];
                Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                for (int y = 0; y < H; y++)
                {
                    int row = y * stride;
                    for (int x = 0; x < W; x++)
                    {
                        int i = row + x * 3;
                        if (buf[i] < thr || buf[i + 1] < thr || buf[i + 2] < thr)
                        {
                            if (x < minX) minX = x;
                            if (x > maxX) maxX = x;
                            if (y < minY) minY = y;
                            if (y > maxY) maxY = y;
                        }
                    }
                }
            }
            finally { bmp.UnlockBits(bd); }
            if (maxX < 0) return Rectangle.Empty;
            return new Rectangle(minX, minY, maxX - minX + 1, maxY - minY + 1);
        }
    }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies 'System.Drawing' | Out-Null

function Write-ComposeResult([string]$work, [bool]$ok, $modes) {
    $obj = @{ ok = $ok; modes = $modes }
    $txt = $obj | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText((Join-Path $work 'mode_compose.json'), $txt,
        (New-Object System.Text.UTF8Encoding($false)))
}

$jobObj = Get-Content -LiteralPath $Job -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $jobObj) { exit 2 }
$work = [string]$jobObj.work_dir
if ([string]::IsNullOrWhiteSpace($work) -or -not (Test-Path -LiteralPath $work)) { exit 2 }
$resPath = Join-Path $work 'abaqus_result.json'
if (-not (Test-Path -LiteralPath $resPath)) { exit 2 }
$res = Get-Content -LiteralPath $resPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $res.ok) { exit 0 }
if (-not $res.images -or -not $res.images.modes) { exit 0 }

$lh = 5.76
$hKeep = 0.379
$mw = 9.0
$entries = @{}
foreach ($p in $res.images.modes.PSObject.Properties) {
    $key = [string]$p.Name
    $modelPng = [string]$p.Value
    if ([string]::IsNullOrWhiteSpace($modelPng) -or -not (Test-Path -LiteralPath $modelPng)) { continue }
    $legendPng = $modelPng
    if ($res.images.legends) {
        $lp = $res.images.legends.PSObject.Properties[$key]
        if ($lp -and $lp.Value -and (Test-Path -LiteralPath ([string]$lp.Value))) { $legendPng = [string]$lp.Value }
    }
    try {
        $li = [System.Drawing.Image]::FromFile($legendPng)
        $liW = $li.Width; $liH = $li.Height; $li.Dispose()
        $mi = [System.Drawing.Image]::FromFile($modelPng)
        $miW = $mi.Width; $miH = $mi.Height; $mi.Dispose()
        if ($liW -le 0 -or $liH -le 0 -or $miW -le 0 -or $miH -le 0) { continue }
        $lw = $lh * (0.25 * $liW) / ($hKeep * $liH)
        $mh = $mw * $miH / $miW
        $outPng = Join-Path $work ('_cae_ai_mode{0}.png' -f $key)
        $info = [CAEAiImg.Composer]::Compose($legendPng, $modelPng, $lw, $lh, $mw, $mh, $hKeep, $outPng)
        $f = $info.Split(';')
        $entries[$key] = @{
            file = $outPng
            dx = [double]::Parse($f[0], [System.Globalization.CultureInfo]::InvariantCulture)
            dy = [double]::Parse($f[1], [System.Globalization.CultureInfo]::InvariantCulture)
            w = [double]::Parse($f[2], [System.Globalization.CultureInfo]::InvariantCulture)
            h = [double]::Parse($f[3], [System.Globalization.CultureInfo]::InvariantCulture)
        }
    } catch {
        continue
    }
}
Write-ComposeResult $work $true $entries
exit 0
