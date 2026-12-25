# no_quickedit.ps1 - disable QuickEdit on the CURRENT console so that
# clicking/dragging the cmd window cannot pause a running Abaqus job.
# Called at the top of CAE-AI_run.bat; harmless when no console is attached.
$ErrorActionPreference = 'SilentlyContinue'

$code = @'
using System;
using System.Runtime.InteropServices;

public static class QuickEditOff
{
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetConsoleMode(IntPtr hConsoleHandle, out uint lpMode);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetConsoleMode(IntPtr hConsoleHandle, uint dwMode);

    public static bool Run()
    {
        IntPtr h = GetStdHandle(-10); // STD_INPUT_HANDLE
        uint mode;
        if (!GetConsoleMode(h, out mode)) return false;
        mode |= 0x0080u;   // ENABLE_EXTENDED_FLAGS
        mode &= ~0x0040u;  // ~ENABLE_QUICK_EDIT_MODE
        return SetConsoleMode(h, mode);
    }
}
'@

try {
    Add-Type -TypeDefinition $code | Out-Null
    [void][QuickEditOff]::Run()
} catch { }

# also make future console windows default to quick-edit off (per user, no admin needed)
try {
    reg add "HKCU\Console" /v QuickEdit /t REG_DWORD /d 0 /f | Out-Null
} catch { }

exit 0
