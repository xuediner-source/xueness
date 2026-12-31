# What Windows knows and the native reader does not tell: whether a field is a password field, of what class a window is, and
# what can be seen of a window (windows-sight.cs; the native reader stops after 400 elements, counted from the end of the page).
# Reads only. One JSON question per input line, one JSON answer per output line; ends when its input ends.
# Two sources: UI Automation (web pages, WPF, WinUI) and the window style ES_PASSWORD, because UI Automation without its
# client-side providers shows a classic Win32 or WinForms password box as an ordinary pane.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8
function Write-Answer($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class XnGuard {
  delegate bool Visit(IntPtr window, IntPtr state);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr state);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
  /// Brings a minimised window back to where it was.
  public static bool Restore(IntPtr window) { return IsIconic(window) && ShowWindowAsync(window, 9); }
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
  /// The dialog that takes the input of this window for itself, or nothing.
  public static long Dialog(IntPtr window) { if (IsWindowEnabled(window)) return 0; IntPtr over = GetWindow(window, 6); return over != window && over != IntPtr.Zero && IsWindowVisible(over) ? over.ToInt64() : 0; }
  public static string ClassOf(IntPtr window) { StringBuilder text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  // ES_PASSWORD means something only for an edit control; elsewhere the bit has other meanings.
  public static bool Secret(IntPtr window) { return window != IntPtr.Zero && ClassOf(window).IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 && (GetWindowLong(window, -16) & 0x20) != 0; }
  public static List<string> Fields(IntPtr root) {
    List<string> found = new List<string>();
    EnumChildWindows(root, delegate(IntPtr window, IntPtr state) { if (Secret(window)) found.Add("42-" + window.ToInt64()); return found.Count < 200; }, IntPtr.Zero);
    return found;
  }
}
'@
} catch { Write-Answer @{ ready = $false }; exit 1 }
# Without it everything else still works, and the window is read the old way.
$sight = $false
try {
  Add-Type -TypeDefinition ([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-sight.cs'), $utf8)) -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing
  [XnSight]::Init(); $sight = $true
} catch { }
$element = [System.Windows.Automation.AutomationElement]
$secret = New-Object System.Windows.Automation.PropertyCondition -ArgumentList $element::IsPasswordProperty, $true
$below = [System.Windows.Automation.TreeScope]::Descendants
Write-Answer @{ ready = $true }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  try {
    $question = $line | ConvertFrom-Json
    switch ($question.ask) {
      'focused' {
        $focused = $element::FocusedElement
        if ($null -eq $focused) { Write-Answer @{ ok = $true; password = $null } }
        else { Write-Answer @{ ok = $true; password = ($focused.Current.IsPassword -or [XnGuard]::Secret([IntPtr]$focused.Current.NativeWindowHandle)) } }
      }
      'fields' {
        $window = [IntPtr][long]$question.window
        $ids = [XnGuard]::Fields($window)
        foreach ($field in $element::FromHandle($window).FindAll($below, $secret)) { $ids.Add(($field.GetRuntimeId() -join '-')) }
        Write-Answer @{ ok = $true; fields = $ids.ToArray() }
      }
      'sight' {
        if (-not $sight) { Write-Answer @{ ok = $false }; break }
        $window = [IntPtr][long]$question.window
        $seen = [XnSight]::Read($window, [int]$question.most, '-', [int]$question.x, [int]$question.y, [int]$question.w, [int]$question.h)
        [Console]::Out.WriteLine('{"ok":true,"dialog":' + [XnGuard]::Dialog($window) + ',' + $seen + '}'); [Console]::Out.Flush()
      }
      'picture' {
        $seen = if ($sight) { [XnSight]::Picture([IntPtr][long]$question.window, [int]$question.x, [int]$question.y, [int]$question.w, [int]$question.h, [int]$question.most) } else { '' }
        [Console]::Out.WriteLine('{"ok":' + $(if ($seen) { 'true,' + $seen } else { 'false' }) + '}'); [Console]::Out.Flush()
      }
      'element' { $now = if ($sight) { [XnSight]::Element([string]$question.id) } else { '' }; [Console]::Out.WriteLine('{"ok":true' + $(if ($now) { ',"element":{' + $now + '}' }) + '}'); [Console]::Out.Flush() }
      'focus' { Write-Answer @{ ok = $true; done = ($sight -and [XnSight]::Focus([string]$question.id)) } }
      'press' { Write-Answer @{ ok = $true; done = ($sight -and [XnSight]::Press([string]$question.id)) } }
      'restore' { Write-Answer @{ ok = $true; done = [XnGuard]::Restore([IntPtr][long]$question.window) } }
      'class' { Write-Answer @{ ok = $true; class = [XnGuard]::ClassOf([IntPtr][long]$question.window) } }
      default { Write-Answer @{ ok = $false } }
    }
  } catch { Write-Answer @{ ok = $false } }
}
