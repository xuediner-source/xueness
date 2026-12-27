# What Windows knows and the native reader does not tell: whether a field is a password field, and of what class a window is.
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
      'class' { Write-Answer @{ ok = $true; class = [XnGuard]::ClassOf([IntPtr][long]$question.window) } }
      default { Write-Answer @{ ok = $false } }
    }
  } catch { Write-Answer @{ ok = $false } }
}
