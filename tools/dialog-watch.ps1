param([int]$Seconds = 90)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class W {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr p);
}
"@
function Text-Of([IntPtr]$h) {
  $n = [W]::GetWindowTextLength($h); if ($n -le 0) { return '' }
  $sb = New-Object System.Text.StringBuilder ($n + 2); [void][W]::GetWindowText($h, $sb, $sb.Capacity); return $sb.ToString()
}
function Class-Of([IntPtr]$h) {
  $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetClassName($h, $sb, 256); return $sb.ToString()
}
function Children-Text([IntPtr]$h) {
  $acc = New-Object System.Collections.Generic.List[string]
  $cb = [W+EnumProc]{ param($c, $p) $t = Text-Of $c; if ($t) { $acc.Add($t) }; return $true }
  [void][W]::EnumChildWindows($h, $cb, [IntPtr]::Zero); return ($acc -join ' | ')
}
$out = Join-Path $PSScriptRoot '..\artifacts\dialog-watch.log'
"=== watch start $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') for $Seconds s ===" | Out-File -FilePath $out -Encoding utf8
$seen = @{}
$end = (Get-Date).AddSeconds($Seconds)
$hit = 0
while ((Get-Date) -lt $end) {
  $cb = [W+EnumProc]{ param($h, $p)
    if (-not [W]::IsWindowVisible($h)) { return $true }
    $cls = Class-Of $h; $txt = Text-Of $h
    if ($cls -eq '#32770' -or $txt -match 'RunDLL|Rundll|Script Host|WScript|Error loading|加载.*模块|找不到') {
      $key = "$cls|$txt"
      if (-not $script:seen.ContainsKey($key)) {
        $script:seen[$key] = 1
        $kids = Children-Text $h
        "$(Get-Date -Format 'HH:mm:ss.fff')  class=$cls  title=$txt  text=$kids" | Out-File -FilePath $out -Append -Encoding utf8
        $script:hit++
      }
    }
    return $true
  }
  [void][W]::EnumWindows($cb, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 200
}
"=== watch end hits=$hit ===" | Out-File -FilePath $out -Append -Encoding utf8
Write-Host "done: $out (hits=$hit)"
