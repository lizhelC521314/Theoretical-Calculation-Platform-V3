# red_ratio.ps1 - report the fraction of "hot" (red/orange) pixels per PNG.
# usage: powershell -NoProfile -ExecutionPolicy Bypass -File red_ratio.ps1 -Files "a.png,b.png"
# output: one line per file: "<ratio>\t<path>"
param([Parameter(Mandatory = $true)][string]$Files)

$ErrorActionPreference = 'Stop'

$cs = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace CAEAiImg
{
    public static class RedRatio
    {
        public static double Of(string path)
        {
            using (Bitmap bmp = new Bitmap(path))
            {
                int W = bmp.Width, H = bmp.Height;
                BitmapData bd = bmp.LockBits(new Rectangle(0, 0, W, H),
                    ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                long hits = 0;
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
                            int b = buf[i], g = buf[i + 1], r = buf[i + 2];
                            if (r >= 170 && g <= 140 && b <= 140) hits++;
                        }
                    }
                }
                finally { bmp.UnlockBits(bd); }
                return (double)hits / (double)(W * H);
            }
        }

        // returns {topFull, botFull, topRight, botRight, W, H}
        // Right = only the x >= 28% width band (left side is reserved for the legend)
        public static int[] Extents(string path)
        {
            using (Bitmap bmp = new Bitmap(path))
            {
                int W = bmp.Width, H = bmp.Height;
                BitmapData bd = bmp.LockBits(new Rectangle(0, 0, W, H),
                    ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                int tf = -1, bf = -1, tr = -1, br = -1;
                try
                {
                    int stride = bd.Stride;
                    byte[] buf = new byte[stride * H];
                    Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                    int xr = (int)(W * 0.28);
                    for (int y = 0; y < H; y++)
                    {
                        int row = y * stride;
                        bool hitF = false, hitR = false;
                        for (int x = 0; x < W; x++)
                        {
                            int i = row + x * 3;
                            int b = buf[i], g = buf[i + 1], r = buf[i + 2];
                            if (r >= 244 && g >= 244 && b >= 244) continue;
                            hitF = true;
                            if (x >= xr) { hitR = true; break; }
                        }
                        if (hitF) { if (tf < 0) tf = y; bf = y; }
                        if (hitR) { if (tr < 0) tr = y; br = y; }
                    }
                }
                finally { bmp.UnlockBits(bd); }
                return new int[] { tf, bf, tr, br, W, H };
            }
        }

        // returns {x0,x1,y0,y1,W,H} of non-white content within x >= bandStart*W
        public static int[] Box(string path, double bandStart)
        {
            using (Bitmap bmp = new Bitmap(path))
            {
                int W = bmp.Width, H = bmp.Height;
                BitmapData bd = bmp.LockBits(new Rectangle(0, 0, W, H),
                    ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                int x0 = -1, x1 = -1, y0 = -1, y1 = -1;
                try
                {
                    int stride = bd.Stride;
                    byte[] buf = new byte[stride * H];
                    Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                    int xr = (int)(W * bandStart);
                    for (int y = 0; y < H; y++)
                    {
                        int row = y * stride;
                        for (int x = xr; x < W; x++)
                        {
                            int i = row + x * 3;
                            int b = buf[i], g = buf[i + 1], r = buf[i + 2];
                            if (r >= 244 && g >= 244 && b >= 244) continue;
                            if (x0 < 0 || x < x0) x0 = x;
                            if (x > x1) x1 = x;
                            if (y0 < 0) y0 = y;
                            y1 = y;
                        }
                    }
                }
                finally { bmp.UnlockBits(bd); }
                return new int[] { x0, x1, y0, y1, W, H };
            }
        }

        // returns {ratio, cx, cy, W, H} of hot pixels; cx/cy = -1 when none
        public static double[] Centroid(string path)
        {
            using (Bitmap bmp = new Bitmap(path))
            {
                int W = bmp.Width, H = bmp.Height;
                BitmapData bd = bmp.LockBits(new Rectangle(0, 0, W, H),
                    ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                long hits = 0; double sx = 0, sy = 0;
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
                            int b = buf[i], g = buf[i + 1], r = buf[i + 2];
                            if (r >= 170 && g <= 140 && b <= 140) { hits++; sx += x; sy += y; }
                        }
                    }
                }
                finally { bmp.UnlockBits(bd); }
                double ratio = (double)hits / (double)(W * H);
                double cx = hits > 0 ? sx / (double)hits : -1.0;
                double cy = hits > 0 ? sy / (double)hits : -1.0;
                return new double[] { ratio, cx, cy, (double)W, (double)H };
            }
        }
    }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies 'System.Drawing' | Out-Null

foreach ($f in ($Files -split ',')) {
    $f = $f.Trim()
    if (-not $f) { continue }
    if (-not (Test-Path -LiteralPath $f)) {
        Write-Output ("-1`t" + $f)
        continue
    }
    try {
        $r = [CAEAiImg.RedRatio]::Of($f)
        Write-Output (([string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{0:F6}', $r)) + "`t" + $f)
        $e = [CAEAiImg.RedRatio]::Extents($f)
        if ($e[0] -ge 0) {
            Write-Output ("HEIGHT`t" + $f + "`t" + ($e[1] - $e[0] + 1) + "`t" + $e[5])
        }
        if ($e[2] -ge 0) {
            Write-Output ("HEIGHTR`t" + $f + "`t" + ($e[3] - $e[2] + 1) + "`t" + $e[5])
        }
        $bf = [CAEAiImg.RedRatio]::Box($f, 0.0)
        if ($bf[0] -ge 0) {
            Write-Output ("SIZEF`t" + $f + "`t" + ($bf[1] - $bf[0] + 1) + "`t" + ($bf[3] - $bf[2] + 1) + "`t" + $bf[4] + "`t" + $bf[5])
        }
        $br = [CAEAiImg.RedRatio]::Box($f, 0.28)
        if ($br[0] -ge 0) {
            Write-Output ("SIZER`t" + $f + "`t" + ($br[1] - $br[0] + 1) + "`t" + ($br[3] - $br[2] + 1) + "`t" + $br[4] + "`t" + $br[5])
        }
        $c = [CAEAiImg.RedRatio]::Centroid($f)
        if ($c[4] -gt 0) {
            $ci = [System.Globalization.CultureInfo]::InvariantCulture
            Write-Output ("CENTROID`t" + $f + "`t" + ([string]::Format($ci, '{0:F1}', $c[1])) + "`t" + ([string]::Format($ci, '{0:F1}', $c[2])) + "`t" + ([string]::Format($ci, '{0:F6}', $c[0])) + "`t" + [int]$c[3] + "`t" + [int]$c[4])
        }
    } catch {
        Write-Output ("-1`t" + $f)
    }
}
