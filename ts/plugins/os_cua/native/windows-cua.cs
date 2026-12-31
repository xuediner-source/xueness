// Windows OS Computer Use: window listing, capture, UI Automation snapshots and one bounded input action.
// Loaded by windows-worker.ps1 (Add-Type, C# 5 for Windows PowerShell 5.1). Nothing here runs anything from a
// request: a request only names a window and one action.
//
// Several techniques follow ZCode's Computer Use design (zai-org/ZCode, Apache-2.0, docs/cua/*): element
// clicks through a UI Automation pattern ladder that needs no foreground, a bounded wait on a pattern call
// that a modal dialog keeps busy, modal dialogs reported by their owner, stale screenshot points refused,
// bounded action settling, advertised UIA actions, clipboard save/restore paste, and disambiguated text selection.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;

public class CuaError : Exception {
  public string Code;
  public CuaError(string code, string message) : base(message) { Code = "os_cua_" + code; }
}

/// One input action as the plugin sends it (refs already resolved to runtime ids and window points).
public class CuaAction {
  public string Type, WindowId, Button, Key, Text, Rid, Option, ToRid, Strategy;
  public string Format, Prefix, Suffix, SelectionType, ActionName, Direction, Label;
  public int X, Y, DeltaY, DeltaX, ToX, ToY, Count, Repeat, HoldMs, WaitMs;
  public double Pages;
  public string[] Modifiers;
  public bool HasPoint, HasExpect, Browsers; public int ExpectX, ExpectY, ExpectW, ExpectH;
}

public static class Cua {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Sequential)] struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT ptMinPosition, ptMaxPosition; public RECT rcNormalPosition; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong32(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetThreadDesktop(uint dwThreadId);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr hDesktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, byte[] pvInfo, uint nLength, out uint lpnLengthNeeded);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, out uint TokenInformation, uint TokenInformationLength, out uint ReturnLength);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr hObject);

  const int MaxWindows = 64, MaxNodes = 150, MaxDepth = 12, MaxVisit = 3000, MaxPngBase64 = 1500000, MaxValue = 120, TextChunk = 32;
  // A pattern call that has not returned by then is left running (a modal dialog it opened keeps it busy).
  const int PatternWaitMs = 4000, MaxPendingPatterns = 8;
  static int PendingPatterns = 0;

  static bool IsTargetElevated(uint pid) {
    if (pid == 0) return false;
    int selfPid = 0;
    try { using (Process self = Process.GetCurrentProcess()) { selfPid = self.Id; } } catch (Exception) { }
    if ((int)pid == selfPid) return false;
    IntPtr hProc = OpenProcess(0x1000u, false, pid);
    if (hProc == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5;
    IntPtr hToken = IntPtr.Zero;
    try {
      if (!OpenProcessToken(hProc, 0x0008u, out hToken)) return Marshal.GetLastWin32Error() == 5;
      uint elevation = 0, retLen = 0;
      if (!GetTokenInformation(hToken, 20, out elevation, 4u, out retLen)) return false;
      return elevation != 0;
    } finally {
      if (hToken != IntPtr.Zero) CloseHandle(hToken);
      CloseHandle(hProc);
    }
  }

  // Owner policy (2026-12-01): terminals take pointer input only (typing there would bypass the shell tool's
  // gate); browsers take no input (the browser tools own web pages). A terminal is a console-class window or a
  // terminal emulator's process; a GUI that a script host (powershell.exe) shows is not a terminal.
  static readonly HashSet<string> TerminalClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow", "VirtualConsoleClass", "mintty", "PuTTY" };
  static readonly HashSet<string> Terminals = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "WindowsTerminal", "wt", "OpenConsole", "powershell_ise", "mintty", "alacritty", "wezterm-gui", "ConEmu", "ConEmu64", "Tabby", "Hyper",
    "kitty", "putty", "MobaXterm", "Termius", "WindTerm", "FinalShell", "Xshell" };
  static string ClassOf(IntPtr hwnd) { StringBuilder name = new StringBuilder(256); GetClassName(hwnd, name, name.Capacity); return name.ToString(); }
  static readonly HashSet<string> Browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "msedge", "chrome", "firefox", "brave", "opera", "vivaldi", "iexplore", "chromium", "arc", "librewolf", "waterfox", "browser", "360se",
    "360chrome", "qqbrowser", "sogouexplorer", "2345explorer", "maxthon", "liebao" };
  // Control types a person acts on; the interactive filter keeps these and named text for context.
  static readonly HashSet<string> Actionable = new HashSet<string> {
    "Button", "CheckBox", "ComboBox", "Edit", "Hyperlink", "ListItem", "MenuItem", "RadioButton", "Slider", "Spinner", "TabItem",
    "TreeItem", "Document", "SplitButton", "DataItem", "List", "Tree", "Tab", "Menu" };
  static readonly HashSet<string> Context = new HashSet<string> { "Text", "Header", "HeaderItem", "StatusBar", "Window" };
  // Unnamed layout containers say nothing to a reader; their children are shown in their place.
  static readonly HashSet<string> Layout = new HashSet<string> { "Pane", "Group", "Custom", "Separator", "Thumb" };

  // Physical pixels everywhere, so window bounds, screenshots and input points agree on scaled displays.
  public static void Init() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
    SetProcessDPIAware();
  }

  static long ExStyle(IntPtr hwnd) { return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, -20).ToInt64() : GetWindowLong32(hwnd, -20); }

  static bool Bounds(IntPtr hwnd, out RECT rect) {
    // The frame bounds exclude the invisible resize border that GetWindowRect includes.
    if (DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) == 0 && rect.Right > rect.Left && rect.Bottom > rect.Top) return true;
    return GetWindowRect(hwnd, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;
  }

  public static Hashtable Describe(IntPtr hwnd, IntPtr foreground) {
    return Describe(hwnd, foreground, false);
  }

  public static Hashtable Describe(IntPtr hwnd, IntPtr foreground, bool includeMinimized) {
    if (!IsWindowVisible(hwnd)) return null;
    bool iconic = IsIconic(hwnd);
    if (iconic && !includeMinimized) return null;
    int cloaked;
    if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return null;
    if ((ExStyle(hwnd) & 0x80) != 0) return null;
    int length = GetWindowTextLength(hwnd);
    if (length <= 0) return null;
    RECT rect;
    if (iconic) {
      WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
      wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
      if (GetWindowPlacement(hwnd, ref wp) && wp.rcNormalPosition.Right > wp.rcNormalPosition.Left && wp.rcNormalPosition.Bottom > wp.rcNormalPosition.Top) rect = wp.rcNormalPosition;
      else { rect = new RECT(); rect.Left = 0; rect.Top = 0; rect.Right = 1; rect.Bottom = 1; }
    } else if (!Bounds(hwnd, out rect)) return null;
    StringBuilder title = new StringBuilder(length + 1);
    GetWindowText(hwnd, title, title.Capacity);
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    string app = "";
    try { using (Process proc = Process.GetProcessById((int)pid)) { app = proc.ProcessName; } } catch (Exception) { }
    Hashtable bounds = new Hashtable();
    bounds["x"] = rect.Left; bounds["y"] = rect.Top; bounds["w"] = rect.Right - rect.Left; bounds["h"] = rect.Bottom - rect.Top;
    Hashtable row = new Hashtable();
    row["id"] = hwnd.ToInt64().ToString(); row["title"] = title.ToString(); row["app"] = app; row["bounds"] = bounds; row["focused"] = hwnd == foreground;
    if (iconic) row["minimized"] = true;
    return row;
  }

  public static object[] Windows() { return Windows(null, false); }

  public static object[] Windows(string appFilter, bool includeMinimized) {
    List<object> rows = new List<object>();
    IntPtr foreground = GetForegroundWindow();
    string filter = String.IsNullOrEmpty(appFilter) ? null : appFilter.Trim();
    EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
      Hashtable row = Describe(hwnd, foreground, includeMinimized);
      if (row != null && rows.Count < MaxWindows) {
        if (filter == null || ((string)row["app"] ?? "").IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0) rows.Add(row);
      }
      return true;
    }, IntPtr.Zero);
    if (rows.Count == 0 && filter == null && GetSystemMetrics(0) <= 0) throw new CuaError("no_desktop", "There is no interactive Windows desktop. Unlock the local desktop and retry.");
    return rows.ToArray();
  }

  public static object[] RunningApps() {
    IntPtr foreground = GetForegroundWindow();
    uint fgPid = 0;
    if (foreground != IntPtr.Zero) GetWindowThreadProcessId(foreground, out fgPid);
    Dictionary<int, Hashtable> byPid = new Dictionary<int, Hashtable>();
    List<Hashtable> ordered = new List<Hashtable>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
      if (!IsWindowVisible(hwnd)) return true;
      int cloaked;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      if ((ExStyle(hwnd) & 0x80) != 0) return true;
      if (GetWindowTextLength(hwnd) <= 0) return true;
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      int ipid = (int)pid;
      if (ipid <= 0) return true;
      Hashtable existing;
      if (byPid.TryGetValue(ipid, out existing)) {
        existing["windowCount"] = (int)existing["windowCount"] + 1;
        if (pid == fgPid) existing["active"] = true;
        return true;
      }
      string name = "";
      try { using (Process proc = Process.GetProcessById(ipid)) { name = proc.ProcessName; } } catch (Exception) { }
      if (String.IsNullOrEmpty(name)) return true;
      Hashtable entry = new Hashtable();
      entry["pid"] = ipid;
      entry["name"] = name;
      entry["active"] = pid == fgPid;
      entry["windowCount"] = 1;
      byPid[ipid] = entry;
      ordered.Add(entry);
      return true;
    }, IntPtr.Zero);
    ordered.Sort(delegate(Hashtable a, Hashtable b) {
      bool aa = (bool)a["active"], bb = (bool)b["active"];
      if (aa != bb) return aa ? -1 : 1;
      return String.Compare((string)a["name"], (string)b["name"], StringComparison.OrdinalIgnoreCase);
    });
    if (ordered.Count > MaxWindows) ordered.RemoveRange(MaxWindows, ordered.Count - MaxWindows);
    return ordered.ToArray();
  }

  static string DisplayIdFor(Screen screen, int index) {
    try {
      POINT center = new POINT();
      center.X = screen.Bounds.Left + Math.Max(1, screen.Bounds.Width / 2);
      center.Y = screen.Bounds.Top + Math.Max(1, screen.Bounds.Height / 2);
      IntPtr hmon = MonitorFromPoint(center, 2);
      if (hmon != IntPtr.Zero) return hmon.ToInt64().ToString();
    } catch (Exception) { }
    return (index + 1).ToString();
  }

  static double DisplayScaleFor(Screen screen) {
    try {
      POINT center = new POINT();
      center.X = screen.Bounds.Left + Math.Max(1, screen.Bounds.Width / 2);
      center.Y = screen.Bounds.Top + Math.Max(1, screen.Bounds.Height / 2);
      IntPtr hmon = MonitorFromPoint(center, 2);
      uint dx, dy;
      if (hmon != IntPtr.Zero && GetDpiForMonitor(hmon, 0, out dx, out dy) == 0 && dx > 0) return Math.Round(dx / 96.0, 2);
    } catch (Exception) { }
    return 1.0;
  }

  public static object[] Screens() {
    Screen[] all = Screen.AllScreens;
    List<object> rows = new List<object>();
    if (all != null) {
      for (int i = 0; i < all.Length; i++) {
        Screen s = all[i];
        Hashtable bounds = new Hashtable();
        bounds["x"] = s.Bounds.Left; bounds["y"] = s.Bounds.Top; bounds["w"] = s.Bounds.Width; bounds["h"] = s.Bounds.Height;
        Hashtable row = new Hashtable();
        row["id"] = DisplayIdFor(s, i);
        row["bounds"] = bounds;
        row["scaleFactor"] = DisplayScaleFor(s);
        row["primary"] = s.Primary;
        row["name"] = s.DeviceName;
        rows.Add(row);
      }
    }
    return rows.ToArray();
  }

  public static Hashtable CursorPos() {
    POINT pt;
    if (!GetCursorPos(out pt)) throw new CuaError("unavailable", "Cursor position is unavailable on this desktop.");
    Hashtable row = new Hashtable();
    row["x"] = pt.X; row["y"] = pt.Y;
    return row;
  }

  static string DesktopName(IntPtr hDesktop) {
    if (hDesktop == IntPtr.Zero) return null;
    uint needed = 0;
    GetUserObjectInformationW(hDesktop, 2, null, 0, out needed);
    if (needed == 0 || needed > 4096) return null;
    byte[] buf = new byte[needed];
    if (!GetUserObjectInformationW(hDesktop, 2, buf, needed, out needed)) return null;
    return Encoding.Unicode.GetString(buf).TrimEnd('\0');
  }

  static bool IsInteractiveDesktop(out string threadName, out string inputName) {
    threadName = null;
    inputName = null;
    if (GetSystemMetrics(0) <= 0 || GetSystemMetrics(1) <= 0) return false;
    IntPtr threadDesktop = GetThreadDesktop(GetCurrentThreadId());
    threadName = DesktopName(threadDesktop);
    IntPtr inputDesktop = OpenInputDesktop(0, false, 0x0001);
    try {
      inputName = DesktopName(inputDesktop);
    } finally {
      if (inputDesktop != IntPtr.Zero) CloseDesktop(inputDesktop);
    }
    if (String.IsNullOrEmpty(threadName) || String.IsNullOrEmpty(inputName)) return false;
    return String.Equals(threadName, inputName, StringComparison.OrdinalIgnoreCase);
  }

  public static Hashtable AccessStatus() {
    bool hasDesktop = GetSystemMetrics(0) > 0 && GetSystemMetrics(1) > 0;
    string threadDesktopName, inputDesktopName;
    bool interactive = IsInteractiveDesktop(out threadDesktopName, out inputDesktopName);
    bool uiaReady = false;
    try { uiaReady = AutomationElement.RootElement != null; } catch (Exception) { }
    bool elevated = false;
    try {
      using (WindowsIdentity id = WindowsIdentity.GetCurrent()) {
        if (id != null) elevated = new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
      }
    } catch (Exception) { }
    Hashtable status = new Hashtable();
    status["ready"] = hasDesktop && uiaReady;
    status["platform"] = "win32";
    status["backend"] = "powershell-uia";
    status["accessibility"] = uiaReady ? "granted" : "denied";
    status["screenRecording"] = interactive ? "granted" : "denied";
    status["interactiveDesktop"] = interactive;
    status["elevated"] = elevated;
    if (hasDesktop) {
      try { status["displays"] = Screens(); } catch (Exception) { }
      try { status["cursor"] = CursorPos(); } catch (Exception) { }
    }
    if (!hasDesktop) status["message"] = "No Windows desktop is available.";
    else if (!uiaReady) status["message"] = "Windows UI Automation root is unavailable.";
    else if (!interactive) status["message"] = "Running on non-interactive desktop (" + (threadDesktopName ?? "unknown") + "; active input desktop is " + (inputDesktopName ?? "unavailable") + "). UI Automation and window capture work, while desktop screen capture and synthetic input may be restricted.";
    return status;
  }

  static IntPtr Resolve(string id, out Hashtable window) {
    long value;
    if (String.IsNullOrEmpty(id) || !Int64.TryParse(id, out value)) throw new CuaError("invalid_request", "A windowId from os_windows is required.");
    IntPtr hwnd = new IntPtr(value);
    window = IsWindow(hwnd) ? Describe(hwnd, GetForegroundWindow(), false) : null;
    if (window == null) throw new CuaError("window_changed", "The window has closed, been minimised or hidden. Run os_windows again.");
    return hwnd;
  }

  /// The window as it is listed, and the dialog that takes its input, if there is one.
  public static Hashtable Frame(string id) {
    Hashtable window; IntPtr hwnd = Resolve(id, out window);
    Hashtable frame = new Hashtable(); frame["window"] = window;
    Hashtable dialog = ModalDialog(hwnd); if (dialog != null) frame["dialog"] = dialog;
    return frame;
  }

  // A modal dialog the window owns: the window is disabled while the dialog (an enabled popup it owns) is up.
  static Hashtable ModalDialog(IntPtr hwnd) {
    if (IsWindowEnabled(hwnd)) return null;
    IntPtr popup = GetWindow(hwnd, 6);
    if (popup == IntPtr.Zero || popup == hwnd) return null;
    return Describe(popup, GetForegroundWindow(), false);
  }
  static CuaError DialogOpen(Hashtable dialog) {
    return new CuaError("dialog_open", "A dialog is open over this window: \"" + Clip((string)dialog["title"], 120) + "\" windowId=" + dialog["id"] + ". The window takes no input until it closes; act on the dialog (os_snapshot it) or dismiss it first.");
  }

  static string Encode(Bitmap bitmap, out int width, out int height) {
    Bitmap current = bitmap;
    try {
      for (int attempt = 0; attempt < 10; attempt++) {
        using (MemoryStream stream = new MemoryStream()) {
          current.Save(stream, ImageFormat.Png);
          string encoded = Convert.ToBase64String(stream.ToArray());
          if (encoded.Length <= MaxPngBase64) { width = current.Width; height = current.Height; return encoded; }
        }
        // Too large for one tool result: shrink and try again. The caller gets the original bounds to convert points.
        int w = Math.Max(1, (int)(current.Width * 0.8)), h = Math.Max(1, (int)(current.Height * 0.8));
        Bitmap smaller = new Bitmap(w, h);
        try {
          using (Graphics g = Graphics.FromImage(smaller)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(current, 0, 0, w, h); }
        } catch (Exception) {
          smaller.Dispose();
          throw;
        }
        if (current != bitmap) current.Dispose();
        current = smaller;
      }
    } finally { if (current != bitmap) current.Dispose(); }
    throw new CuaError("result_limit", "The screenshot exceeded its byte limit. Try capturing a smaller window.");
  }

  static bool IsUniformBlank(Bitmap bmp) {
    if (bmp == null || bmp.Width < 1 || bmp.Height < 1) return true;
    int insetX = bmp.Width >= 64 ? Math.Min(16, bmp.Width / 12) : 0;
    int insetTop = bmp.Height >= 80 ? Math.Min(42, bmp.Height / 3) : 0;
    int insetBottom = bmp.Height >= 64 ? Math.Min(16, bmp.Height / 12) : 0;
    int x0 = insetX, x1 = Math.Max(x0 + 1, bmp.Width - insetX);
    int y0 = insetTop, y1 = Math.Max(y0 + 1, bmp.Height - insetBottom);
    int stepX = Math.Max(1, (x1 - x0) / 24);
    int stepY = Math.Max(1, (y1 - y0) / 24);
    Color first = bmp.GetPixel(x0, y0);
    bool whiteOrBlack = (first.R == 255 && first.G == 255 && first.B == 255) || (first.R == 0 && first.G == 0 && first.B == 0) || first.A == 0;
    if (!whiteOrBlack) return false;
    for (int y = y0; y < y1; y += stepY) {
      for (int x = x0; x < x1; x += stepX) {
        Color c = bmp.GetPixel(x, y);
        if (c.R != first.R || c.G != first.G || c.B != first.B || c.A != first.A) return false;
      }
    }
    return true;
  }

  public static Hashtable Screenshot(string windowId) { return Screenshot(windowId, null, false, 0, 0, 0, 0); }

  public static Hashtable Screenshot(string windowId, string displayId, bool hasRegion, int rx, int ry, int rw, int rh) {
    RECT area; Bitmap bitmap = null; bool blankFrame = false;
    if (String.IsNullOrEmpty(windowId)) {
      Screen selected = null;
      Screen[] all = Screen.AllScreens;
      if (!String.IsNullOrEmpty(displayId) && all != null) {
        for (int i = 0; i < all.Length; i++) {
          if (DisplayIdFor(all[i], i) == displayId || (i + 1).ToString() == displayId || String.Equals(all[i].DeviceName, displayId, StringComparison.OrdinalIgnoreCase)) { selected = all[i]; break; }
        }
        if (selected == null) throw new CuaError("capture_failed", "Requested display was not found.");
      } else if (all != null && all.Length > 0) {
        selected = Screen.PrimaryScreen ?? all[0];
      }
      int sx = 0, sy = 0, w, h;
      if (selected != null) {
        sx = selected.Bounds.Left; sy = selected.Bounds.Top; w = selected.Bounds.Width; h = selected.Bounds.Height;
      } else {
        w = GetSystemMetrics(0); h = GetSystemMetrics(1);
      }
      if (w <= 0 || h <= 0) throw new CuaError("no_desktop", "The primary display is unavailable. Unlock the local desktop and retry.");
      area = new RECT(); area.Left = sx; area.Top = sy; area.Right = sx + w; area.Bottom = sy + h;
      bitmap = new Bitmap(w, h);
      try {
        using (Graphics g = Graphics.FromImage(bitmap)) g.CopyFromScreen(sx, sy, 0, 0, new Size(w, h));
      } catch (Exception) {
        bitmap.Dispose();
        throw new CuaError("capture_failed", "Desktop screen capture is unavailable on this session. Pass a windowId to capture a specific window, or unlock the local desktop.");
      }
      blankFrame = IsUniformBlank(bitmap);
    } else {
      Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
      RECT full;
      if (!GetWindowRect(hwnd, out full)) throw new CuaError("window_changed", "The window has closed, been minimised or hidden. Run os_windows again.");
      if (!Bounds(hwnd, out area)) area = full;
      int fw = full.Right - full.Left, fh = full.Bottom - full.Top;
      if (fw <= 0 || fh <= 0) throw new CuaError("window_changed", "The window has zero size or was minimised. Run os_windows again.");
      string tdName, idName;
      bool interactive = IsInteractiveDesktop(out tdName, out idName);
      using (Bitmap whole = new Bitmap(fw, fh)) {
        bool drawn;
        using (Graphics g = Graphics.FromImage(whole)) {
          IntPtr hdc = g.GetHdc();
          // PW_RENDERFULLCONTENT: the window draws itself, so a window covered by others is still captured.
          try { drawn = PrintWindow(hwnd, hdc, 2); } finally { g.ReleaseHdc(hdc); }
        }
        if (!drawn && interactive) {
          try { using (Graphics g = Graphics.FromImage(whole)) g.CopyFromScreen(full.Left, full.Top, 0, 0, new Size(fw, fh)); } catch (Exception) { }
        }
        // Crop the invisible resize border so image points line up with the reported bounds.
        Rectangle crop = new Rectangle(area.Left - full.Left, area.Top - full.Top, area.Right - area.Left, area.Bottom - area.Top);
        crop.Intersect(new Rectangle(0, 0, fw, fh));
        if (crop.IsEmpty || crop.Width <= 0 || crop.Height <= 0) throw new CuaError("window_changed", "The window bounds are outside its capture area. Run os_windows again.");
        bitmap = whole.Clone(crop, whole.PixelFormat);
      }
      blankFrame = IsUniformBlank(bitmap);
      if (blankFrame && interactive && bitmap.Width > 0 && bitmap.Height > 0) {
        Bitmap fallback = null;
        try {
          fallback = new Bitmap(bitmap.Width, bitmap.Height);
          using (Graphics g = Graphics.FromImage(fallback)) g.CopyFromScreen(area.Left, area.Top, 0, 0, new Size(bitmap.Width, bitmap.Height));
          if (!IsUniformBlank(fallback)) {
            bitmap.Dispose();
            bitmap = fallback;
            fallback = null;
            blankFrame = false;
          }
        } catch (Exception) {
        } finally {
          if (fallback != null) fallback.Dispose();
        }
      }
    }
    try {
      if (hasRegion && bitmap.Width > 0 && bitmap.Height > 0) {
        int cx = Math.Max(0, Math.Min(bitmap.Width - 1, rx));
        int cy = Math.Max(0, Math.Min(bitmap.Height - 1, ry));
        int cw = Math.Max(1, Math.Min(bitmap.Width - cx, rw > 0 ? rw : bitmap.Width - cx));
        int ch = Math.Max(1, Math.Min(bitmap.Height - cy, rh > 0 ? rh : bitmap.Height - cy));
        Bitmap cropped = bitmap.Clone(new Rectangle(cx, cy, cw, ch), bitmap.PixelFormat);
        bitmap.Dispose();
        bitmap = cropped;
        area.Left = area.Left + cx; area.Top = area.Top + cy; area.Right = area.Left + cw; area.Bottom = area.Top + ch;
      }
      int width, height;
      Hashtable bounds = new Hashtable();
      bounds["x"] = area.Left; bounds["y"] = area.Top; bounds["w"] = area.Right - area.Left; bounds["h"] = area.Bottom - area.Top;
      Hashtable result = new Hashtable();
      result["pngBase64"] = Encode(bitmap, out width, out height); result["width"] = width; result["height"] = height; result["bounds"] = bounds;
      if (blankFrame) result["blankFrame"] = true;
      return result;
    } finally { bitmap.Dispose(); }
  }

  static string Clip(string value, int limit) { if (String.IsNullOrEmpty(value)) return ""; value = value.Replace("\r", " ").Replace("\n", " "); return value.Length > limit ? value.Substring(0, limit) : value; }
  static string RoleOf(AutomationElement.AutomationElementInformation info) { return info.ControlType.ProgrammaticName.Replace("ControlType.", ""); }
  static string Number(double value) { return value.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture); }

  // State a text-only model needs to check its own work: field values (never a password field's), slider
  // positions, toggle, selection and expansion. Falls back to TextPattern for modern Win11 editors.
  static void AddState(AutomationElement element, AutomationElement.AutomationElementInformation info, string role, Hashtable node) {
    object pattern;
    if (role == "Edit" || role == "ComboBox" || role == "Spinner" || role == "Document") {
      if (Secret(info)) node["password"] = true;
      else if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
        string value = Clip(((ValuePattern)pattern).Current.Value, MaxValue);
        if (value.Length > 0) node["value"] = value;
      }
      if (!Secret(info) && !node.ContainsKey("value") && (role == "Edit" || role == "Document") && element.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
        try {
          string textVal = Clip(((TextPattern)pattern).DocumentRange.GetText(MaxValue), MaxValue);
          if (textVal.Length > 0) node["value"] = textVal;
        } catch (Exception) { }
      }
    }
    if ((role == "Slider" || role == "Spinner" || role == "ProgressBar" || role == "ScrollBar") && !node.ContainsKey("value") && element.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) {
      RangeValuePattern.RangeValuePatternInformation range = ((RangeValuePattern)pattern).Current;
      node["value"] = Number(range.Value) + " (range " + Number(range.Minimum) + " to " + Number(range.Maximum) + ")";
    }
    if ((role == "CheckBox" || role == "Button" || role == "MenuItem") && element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) {
      ToggleState state = ((TogglePattern)pattern).Current.ToggleState;
      node["toggle"] = state == ToggleState.On ? "on" : state == ToggleState.Off ? "off" : "mixed";
    }
    if ((role == "ListItem" || role == "RadioButton" || role == "TabItem" || role == "TreeItem" || role == "DataItem") && element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
      node["selected"] = ((SelectionItemPattern)pattern).Current.IsSelected;
    if ((role == "ComboBox" || role == "TreeItem" || role == "MenuItem" || role == "SplitButton") && element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      ExpandCollapseState state = ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState;
      if (state != ExpandCollapseState.LeafNode) node["expanded"] = state == ExpandCollapseState.Expanded || state == ExpandCollapseState.PartiallyExpanded;
    }
  }

  static string[] SupportedActions(AutomationElement element, AutomationElement.AutomationElementInformation info, string role) {
    List<string> actions = new List<string>();
    object pattern;
    if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) actions.Add("invoke");
    if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) actions.Add("toggle");
    if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      actions.Add("select");
      actions.Add("add_to_selection");
      actions.Add("remove_from_selection");
    }
    if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      if (((ExpandCollapsePattern)pattern).Current.ExpandCollapseState != ExpandCollapseState.LeafNode) {
        actions.Add("expand");
        actions.Add("collapse");
      }
    }
    if (!Secret(info) && element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && !((ValuePattern)pattern).Current.IsReadOnly) actions.Add("set_value");
    if (element.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern) && !((RangeValuePattern)pattern).Current.IsReadOnly) actions.Add("range_value");
    if (element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) actions.Add("scroll_into_view");
    if (info.IsKeyboardFocusable && role != "Window") actions.Add("focus");
    return actions.ToArray();
  }

  static string RuntimeIdOf(AutomationElement element) {
    int[] id = element.GetRuntimeId();
    string[] parts = new string[id.Length];
    for (int i = 0; i < id.Length; i++) parts[i] = id[i].ToString();
    return String.Join(".", parts);
  }

  // `filter` "interactive" keeps actionable controls and named text; structure in between is skipped and
  // its children rise to the nearest kept ancestor. "all" still skips unnamed layout containers. Every node
  // carries its UIA runtime id, from which the plugin gives it a ref that stays the same across snapshots.
  public static Hashtable Snapshot(string windowId, string filter, bool boxes) {
    Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    int originX = (int)bounds["x"], originY = (int)bounds["y"], width = (int)bounds["w"], height = (int)bounds["h"];
    uint windowPid = 0; GetWindowThreadProcessId(hwnd, out windowPid);
    bool interactive = filter == "interactive";
    AutomationElement root;
    try { root = AutomationElement.FromHandle(hwnd); }
    catch (Exception) { throw new CuaError("window_unresolved", "UI Automation could not read this window. Try another visible window."); }
    string focusedRid = null;
    try {
      AutomationElement focusedEl = AutomationElement.FocusedElement;
      if (focusedEl != null && focusedEl.Current.ProcessId == (int)windowPid) focusedRid = RuntimeIdOf(focusedEl);
    } catch (Exception) { }
    if (focusedRid == null) {
      try {
        uint dummy; uint tid = GetWindowThreadProcessId(hwnd, out dummy);
        GUITHREADINFO gti = new GUITHREADINFO(); gti.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (GetGUIThreadInfo(tid, ref gti) && gti.hwndFocus != IntPtr.Zero) {
          AutomationElement threadFocused = AutomationElement.FromHandle(gti.hwndFocus);
          if (threadFocused != null) focusedRid = RuntimeIdOf(threadFocused);
        }
      } catch (Exception) { }
    }
    List<object> nodes = new List<object>();
    bool truncated = false; int visited = 0;
    // (element, tree depth, depth among emitted nodes)
    Stack<Tuple<AutomationElement, int, int>> pending = new Stack<Tuple<AutomationElement, int, int>>();
    pending.Push(Tuple.Create(root, 0, 0));
    TreeWalker walker = TreeWalker.ControlViewWalker;
    while (pending.Count > 0) {
      Tuple<AutomationElement, int, int> entry = pending.Pop();
      AutomationElement element = entry.Item1; int depth = entry.Item2, shown = entry.Item3;
      if (nodes.Count >= MaxNodes || ++visited > MaxVisit) { truncated = true; break; }
      int childShown = shown;
      try {
        AutomationElement.AutomationElementInformation info = element.Current;
        string role = RoleOf(info);
        bool named = !String.IsNullOrEmpty(info.Name);
        bool emit = interactive ? depth == 0 || Actionable.Contains(role) || (named && Context.Contains(role)) : depth == 0 || named || !Layout.Contains(role);
        if (emit) {
          Hashtable node = new Hashtable();
          node["depth"] = shown;
          node["role"] = role;
          node["ref"] = "w" + nodes.Count;
          string rid = RuntimeIdOf(element);
          node["rid"] = rid;
          if (info.HasKeyboardFocus || (focusedRid != null && rid == focusedRid)) node["focused"] = true;
          // A password field shows its label (so the model can tell the person which field to fill), never its value.
          if (named) node["label"] = Clip(info.Name, 120);
          node["enabled"] = info.IsEnabled;
          System.Windows.Rect box = info.BoundingRectangle;
          if (!box.IsEmpty && !info.IsOffscreen) {
            int px = (int)(box.X + box.Width / 2) - originX, py = (int)(box.Y + box.Height / 2) - originY;
            if (px >= 0 && py >= 0 && px < width && py < height) { Hashtable point = new Hashtable(); point["x"] = px; point["y"] = py; node["point"] = point; }
            if (boxes) { Hashtable size = new Hashtable(); size["x"] = (int)box.X - originX; size["y"] = (int)box.Y - originY; size["w"] = (int)box.Width; size["h"] = (int)box.Height; node["box"] = size; }
          }
          try { AddState(element, info, role, node); } catch (Exception) { }
          try {
            string[] actions = SupportedActions(element, info, role);
            if (actions.Length > 0) node["actions"] = actions;
          } catch (Exception) { }
          nodes.Add(node);
          childShown = shown + 1;
        }
        if (depth >= MaxDepth) continue;
        List<AutomationElement> children = new List<AutomationElement>();
        for (AutomationElement child = walker.GetFirstChild(element); child != null && children.Count < MaxNodes; child = walker.GetNextSibling(child)) children.Add(child);
        for (int i = children.Count - 1; i >= 0; i--) pending.Push(Tuple.Create(children[i], depth + 1, childShown));
      } catch (ElementNotAvailableException) { }
    }
    Hashtable result = new Hashtable();
    result["window"] = window; result["nodes"] = nodes.ToArray(); result["truncated"] = truncated;
    Hashtable dialog = ModalDialog(hwnd);
    if (dialog != null) result["dialog"] = dialog;
    return result;
  }

  static int[] ParseRuntimeId(string rid) {
    string[] parts = (rid ?? "").Split('.');
    if (parts.Length < 1 || parts.Length > 16) throw new CuaError("invalid_request", "Invalid element reference.");
    int[] id = new int[parts.Length];
    for (int i = 0; i < parts.Length; i++) if (!Int32.TryParse(parts[i], out id[i])) throw new CuaError("invalid_request", "Invalid element reference.");
    return id;
  }

  // The element a snapshot ref named, found again under the same window by its runtime id.
  static AutomationElement FindElement(IntPtr hwnd, string rid) {
    int[] id = ParseRuntimeId(rid);
    AutomationElement root;
    try { root = AutomationElement.FromHandle(hwnd); }
    catch (Exception) { throw new CuaError("window_unresolved", "UI Automation could not read this window."); }
    int[] own = root.GetRuntimeId();
    bool same = own.Length == id.Length;
    for (int i = 0; same && i < id.Length; i++) same = own[i] == id[i];
    if (same) return root;
    AutomationElement found = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.RuntimeIdProperty, id));
    if (found == null) throw new CuaError("element_stale", "That element is gone or has changed. Run os_snapshot again and use a fresh ref.");
    return found;
  }

  // What a text-only model reads after input: the element it acted on, what has focus, and which window is in front.
  static Hashtable Brief(AutomationElement element, int windowPid) {
    AutomationElement.AutomationElementInformation info = element.Current;
    Hashtable row = new Hashtable();
    string role = RoleOf(info);
    row["role"] = role;
    if (!String.IsNullOrEmpty(info.Name)) row["label"] = Clip(info.Name, 120);
    // Another application's field values are not read back.
    if (info.ProcessId == windowPid) { try { AddState(element, info, role, row); } catch (Exception) { } }
    else row["otherApp"] = true;
    return row;
  }

  static Hashtable Observe(IntPtr hwnd, AutomationElement target) {
    Hashtable after = new Hashtable();
    // The action closed the window (a dialog's OK, say): there is nothing of it left to read back.
    if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) { if (target != null) after["targetGone"] = true; return after; }
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    IntPtr front = GetForegroundWindow();
    after["targetInFront"] = front == hwnd;
    int length = GetWindowTextLength(front);
    if (front != hwnd && length > 0) { StringBuilder title = new StringBuilder(length + 1); GetWindowText(front, title, title.Capacity); after["frontWindow"] = Clip(title.ToString(), 200); }
    try { AutomationElement focused = AutomationElement.FocusedElement; if (focused != null) after["focused"] = Brief(focused, (int)pid); } catch (Exception) { }
    if (target != null) { try { after["target"] = Brief(target, (int)pid); } catch (ElementNotAvailableException) { after["targetGone"] = true; } }
    return after;
  }

  static string WindowFingerprint(IntPtr hwnd) { return WindowFingerprint(hwnd, null); }

  static string WindowFingerprint(IntPtr hwnd, AutomationElement target) {
    if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) return "gone";
    IntPtr front = GetForegroundWindow();
    IntPtr popup = IsWindowEnabled(hwnd) ? IntPtr.Zero : GetWindow(hwnd, 6);
    string focusKey = "";
    try {
      AutomationElement f = AutomationElement.FocusedElement;
      if (f != null) {
        AutomationElement.AutomationElementInformation info = f.Current;
        string val = "";
        object p;
        if (!Secret(info) && f.TryGetCurrentPattern(ValuePattern.Pattern, out p)) val = ((ValuePattern)p).Current.Value ?? "";
        focusKey = RuntimeIdOf(f) + ":" + Clip(info.Name, 40) + ":" + Clip(val, 40);
      }
    } catch (Exception) { }
    string targetKey = "";
    if (target != null) {
      try {
        object tp;
        if (target.TryGetCurrentPattern(TogglePattern.Pattern, out tp)) targetKey += "|t=" + ((TogglePattern)tp).Current.ToggleState.ToString();
        if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out tp)) targetKey += "|s=" + ((SelectionItemPattern)tp).Current.IsSelected.ToString();
        if (target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out tp)) targetKey += "|e=" + ((ExpandCollapsePattern)tp).Current.ExpandCollapseState.ToString();
        if (!Secret(target.Current) && target.TryGetCurrentPattern(ValuePattern.Pattern, out tp)) targetKey += "|v=" + Clip(((ValuePattern)tp).Current.Value ?? "", 40);
      } catch (Exception) { }
    }
    return front.ToInt64().ToString() + "|" + popup.ToInt64().ToString() + "|" + focusKey + targetKey;
  }

  // ActionSettler: wait briefly for immediate window state / focus transitions to stabilize without wasting fixed sleeps.
  static void SettleAfterAction(IntPtr hwnd) { SettleAfterAction(hwnd, null, null); }

  static void SettleAfterAction(IntPtr hwnd, AutomationElement target, string beforeFp) {
    Thread.Sleep(110);
    string prev = WindowFingerprint(hwnd, target);
    bool changed = beforeFp != null && prev != beforeFp;
    for (int i = 0; i < 6; i++) {
      Thread.Sleep(110);
      string curr = WindowFingerprint(hwnd, target);
      if (curr == "gone") break;
      if (beforeFp != null && curr != beforeFp) changed = true;
      if (curr == prev && (beforeFp == null || changed || i >= 2)) break;
      prev = curr;
    }
  }

  static Hashtable Done(IntPtr hwnd, AutomationElement target, string path) {
    Hashtable result = new Hashtable();
    result["applied"] = true; result["path"] = path; result["after"] = Observe(hwnd, target);
    return result;
  }

  // The element under a screen point is the target, lies inside it (a label within a list item), or is a
  // container that hit-tests for its parts (a list answering for its scroll buttons). Anything else (a
  // neighbour or a popup over it) is a miss.
  static bool HitsElement(System.Windows.Point point, AutomationElement target) {
    AutomationElement hit;
    try { hit = AutomationElement.FromPoint(point); } catch (Exception) { return false; }
    if (hit == null) return false;
    TreeWalker walker = TreeWalker.ControlViewWalker;
    try {
      AutomationElement up = hit;
      for (int depth = 0; up != null && depth < 6; depth++) { if (Automation.Compare(up, target)) return true; up = walker.GetParent(up); }
      up = walker.GetParent(target);
      for (int depth = 0; up != null && depth < 3; depth++) {
        string role = RoleOf(up.Current);
        if (role == "Window" || role == "Pane") return false;
        if (Automation.Compare(up, hit)) return true;
        up = walker.GetParent(up);
      }
    } catch (Exception) { return false; }
    return false;
  }

  // UI Automation without its client-side providers shows a classic Win32 or WinForms password box as an ordinary pane,
  // so the window style ES_PASSWORD of an edit control counts as well.
  static bool Secret(AutomationElement.AutomationElementInformation info) {
    if (info.IsPassword) return true;
    IntPtr own = new IntPtr(info.NativeWindowHandle);
    return own != IntPtr.Zero && ClassOf(own).IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 && (GetWindowLong32(own, -16) & 0x20) != 0;
  }
  static bool FocusIsPassword() {
    try { AutomationElement focused = AutomationElement.FocusedElement; return focused != null && Secret(focused.Current); } catch (Exception) { return false; }
  }
  static CuaError SecureField() { return new CuaError("secure_field", "The focused field is a password field. Ask the person to type it themselves."); }

  // Runs one UI Automation pattern call with a deadline. A call still running at the deadline is left to
  // finish (a modal dialog it opened keeps it busy) and reported as pending; it is never repeated.
  static bool CallPattern(ThreadStart call) {
    if (Interlocked.Increment(ref PendingPatterns) > MaxPendingPatterns) {
      Interlocked.Decrement(ref PendingPatterns);
      throw new CuaError("busy", "Too many UI Automation actions are still pending in target applications. Dismiss any open modal dialogs before retrying.");
    }
    Exception failure = null;
    Thread worker = new Thread(delegate() {
      try { call(); }
      catch (Exception error) { failure = error; }
      finally { Interlocked.Decrement(ref PendingPatterns); }
    });
    worker.SetApartmentState(ApartmentState.MTA);
    worker.IsBackground = true;
    try {
      worker.Start();
    } catch (Exception) {
      Interlocked.Decrement(ref PendingPatterns);
      throw;
    }
    if (!worker.Join(PatternWaitMs)) return false;
    if (failure is ElementNotEnabledException) throw new CuaError("element_disabled", "That element is disabled.");
    if (failure is InvalidOperationException) throw new CuaError("action_unavailable", "UI Automation could not execute that pattern in the control's current state.");
    if (failure is ElementNotAvailableException) throw new CuaError("action_failed", "The element went away while it was being acted on.");
    if (failure != null) throw new CuaError("action_failed", "The application did not complete that action.");
    return true;
  }

  // Win32/WinForms buttons can throw InvalidOperationException from MTA InvokePattern.Invoke() before executing.
  // When the button owns a live enabled HWND, BM_CLICK (0x00F5) invokes it cleanly without foreground focus.
  static Hashtable TryBmClick(IntPtr hwnd, AutomationElement target, string beforeFp) {
    int nativeHwnd = 0;
    string role = "";
    try {
      AutomationElement.AutomationElementInformation info = target.Current;
      nativeHwnd = info.NativeWindowHandle;
      role = RoleOf(info);
    } catch (Exception) { return null; }
    if (nativeHwnd == 0 || (role != "Button" && role != "SplitButton")) return null;
    IntPtr btnHwnd = new IntPtr(nativeHwnd);
    if (!IsWindow(btnHwnd) || !IsWindowEnabled(btnHwnd)) return null;
    bool finished = CallPattern(delegate() { SendMessage(btnHwnd, 0x00F5, IntPtr.Zero, IntPtr.Zero); });
    if (finished) SettleAfterAction(hwnd, target, beforeFp); else Thread.Sleep(50);
    Hashtable result = Done(hwnd, target, "ui_automation");
    if (!finished) result["pending"] = true;
    return result;
  }

  // A plain left click on a ref through UI Automation, ZCode's ladder: Invoke, Toggle, SelectionItem, then
  // ExpandCollapse (a menu item with a submenu is expanded rather than invoked: some menus ignore Invoke; an
  // open element collapses, as a click would). Null when the element offers none of these, so the caller
  // can fall back to real input.
  static Hashtable ClickByPattern(IntPtr hwnd, AutomationElement target, string strategy) {
    object pattern;
    ThreadStart call = null;
    bool isInvoke = false;
    ExpandCollapsePattern expander = target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern) && ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState != ExpandCollapseState.LeafNode ? (ExpandCollapsePattern)pattern : null;
    ThreadStart expand = null;
    if (expander != null) { bool open = expander.Current.ExpandCollapseState == ExpandCollapseState.Expanded; expand = delegate() { if (open) expander.Collapse(); else expander.Expand(); }; }
    if (target.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
      InvokePattern invoke = (InvokePattern)pattern;
      if (expand != null && RoleOf(target.Current) == "MenuItem") {
        call = expand;
      } else {
        isInvoke = true;
        call = delegate() { invoke.Invoke(); };
      }
    }
    else if (target.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) { TogglePattern toggle = (TogglePattern)pattern; call = delegate() { toggle.Toggle(); }; }
    else if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      SelectionItemPattern item = (SelectionItemPattern)pattern;
      object scroll; ScrollItemPattern scroller = target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll) ? (ScrollItemPattern)scroll : null;
      call = delegate() { if (scroller != null) { try { scroller.ScrollIntoView(); } catch (Exception) { } } item.Select(); };
    }
    else call = expand;
    if (call == null) return null;
    if (!target.Current.IsEnabled) throw new CuaError("element_disabled", "That element is disabled.");
    string beforeFp = WindowFingerprint(hwnd, target);
    bool finished;
    try {
      finished = CallPattern(call);
    } catch (CuaError err) {
      if (err.Code == "os_cua_action_unavailable") {
        if (isInvoke && strategy != "a11y") {
          Hashtable bm = TryBmClick(hwnd, target, beforeFp);
          if (bm != null) return bm;
        }
        if (strategy != "a11y") return null;
      }
      throw;
    }
    if (finished) SettleAfterAction(hwnd, target, beforeFp); else Thread.Sleep(50);
    Hashtable result = Done(hwnd, target, "ui_automation");
    if (!finished) result["pending"] = true;
    return result;
  }

  // set_value: a text field's whole value, or a slider's or spinner's number; read back to confirm.
  static Hashtable SetValue(IntPtr hwnd, AutomationElement target, string text) {
    if (Secret(target.Current)) throw SecureField();
    object pattern;
    if (target.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
      ValuePattern value = (ValuePattern)pattern;
      if (value.Current.IsReadOnly) throw new CuaError("value_readonly", "That field is read-only.");
      try { target.SetFocus(); } catch (Exception) { }
      value.SetValue(text ?? "");
      SettleAfterAction(hwnd);
      Hashtable result = Done(hwnd, target, "ui_automation");
      try { result["confirmed"] = String.Equals((value.Current.Value ?? "").Trim(), (text ?? "").Trim(), StringComparison.Ordinal); } catch (Exception) { }
      return result;
    }
    if (target.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) {
      RangeValuePattern range = (RangeValuePattern)pattern;
      double number;
      if (!Double.TryParse((text ?? "").Trim(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out number)) throw new CuaError("invalid_request", "This control takes a number.");
      if (range.Current.IsReadOnly) throw new CuaError("value_readonly", "That control is read-only.");
      if (number < range.Current.Minimum || number > range.Current.Maximum) throw new CuaError("invalid_request", "The number must be from " + Number(range.Current.Minimum) + " to " + Number(range.Current.Maximum) + ".");
      range.SetValue(number);
      SettleAfterAction(hwnd);
      Hashtable result = Done(hwnd, target, "ui_automation");
      try { result["confirmed"] = Math.Abs(range.Current.Value - number) < 1e-9; } catch (Exception) { }
      return result;
    }
    throw new CuaError("value_unsupported", "That element has no settable value. Click it and type, or use the keyboard (arrow keys move a slider).");
  }

  static AutomationElement FindItem(AutomationElement container, string option) {
    AutomationElementCollection all = container.FindAll(TreeScope.Descendants, Condition.TrueCondition);
    AutomationElement partial = null; int partials = 0;
    for (int i = 0; i < all.Count && i < 2000; i++) {
      AutomationElement item = all[i];
      string name;
      try { string role = RoleOf(item.Current); if (role != "ListItem" && role != "TreeItem" && role != "MenuItem" && role != "TabItem" && role != "DataItem" && role != "RadioButton") continue; name = item.Current.Name ?? ""; }
      catch (ElementNotAvailableException) { continue; }
      if (String.Equals(name.Trim(), option.Trim(), StringComparison.OrdinalIgnoreCase)) return item;
      if (name.IndexOf(option.Trim(), StringComparison.OrdinalIgnoreCase) >= 0) { partial = item; partials++; }
    }
    return partials == 1 ? partial : null;
  }

  // Combo boxes and lists: expand if needed, select the named item through UI Automation, collapse again.
  static Hashtable SelectOption(IntPtr hwnd, AutomationElement target, string option) {
    if (String.IsNullOrEmpty(option)) throw new CuaError("invalid_request", "An option name is required.");
    object pattern; ExpandCollapsePattern expander = null;
    string wanted = option.Trim().ToLowerInvariant();
    // A check box (or toggle button): "true"/"false" (or on/off, checked/unchecked) sets its state.
    if (target.TryGetCurrentPattern(TogglePattern.Pattern, out pattern) && !target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      bool? on = wanted == "true" || wanted == "on" || wanted == "checked" || wanted == "yes" ? true : wanted == "false" || wanted == "off" || wanted == "unchecked" || wanted == "no" ? (bool?)false : null;
      if (on == null) throw new CuaError("invalid_request", "For a check box, select \"true\" or \"false\".");
      target.TryGetCurrentPattern(TogglePattern.Pattern, out pattern);
      TogglePattern toggle = (TogglePattern)pattern;
      for (int i = 0; i < 3 && (toggle.Current.ToggleState == ToggleState.On) != on.Value; i++) { toggle.Toggle(); Thread.Sleep(80); }
      SettleAfterAction(hwnd);
      return Done(hwnd, target, "ui_automation");
    }
    // The ref may be the item itself rather than its list.
    if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      string own = (target.Current.Name ?? "").Trim();
      if (own.Length > 0 && own.IndexOf(option.Trim(), StringComparison.OrdinalIgnoreCase) >= 0) {
        object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
        ((SelectionItemPattern)pattern).Select();
        SettleAfterAction(hwnd);
        return Done(hwnd, target, "ui_automation");
      }
    }
    if (target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      expander = (ExpandCollapsePattern)pattern;
      try { expander.Expand(); Thread.Sleep(200); } catch (Exception) { expander = null; }
    }
    try {
      AutomationElement item = FindItem(target, option);
      if (item == null) throw new CuaError("option_not_found", "No single item with that name is in this list. Check the names in os_snapshot.");
      if (item.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) { try { ((ScrollItemPattern)pattern).ScrollIntoView(); } catch (Exception) { } }
      if (item.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) ((SelectionItemPattern)pattern).Select();
      else if (item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) ((InvokePattern)pattern).Invoke();
      else throw new CuaError("select_unsupported", "That item cannot be selected through UI Automation. Click it instead.");
    } finally {
      if (expander != null) { try { expander.Collapse(); } catch (Exception) { } }
    }
    SettleAfterAction(hwnd);
    return Done(hwnd, target, "ui_automation");
  }

  static string HtmlEscape(string value) {
    return (value ?? "").Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
  }

  static string MarkdownToHtml(string md) {
    string[] lines = (md ?? "").Replace("\r\n", "\n").Split('\n');
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < lines.Length; i++) {
      string line = lines[i];
      if (line.StartsWith("### ")) sb.Append("<h3>").Append(HtmlEscape(line.Substring(4))).Append("</h3>");
      else if (line.StartsWith("## ")) sb.Append("<h2>").Append(HtmlEscape(line.Substring(3))).Append("</h2>");
      else if (line.StartsWith("# ")) sb.Append("<h1>").Append(HtmlEscape(line.Substring(2))).Append("</h1>");
      else {
        string escaped = HtmlEscape(line);
        escaped = Regex.Replace(escaped, @"\*\*(.+?)\*\*", "<strong>$1</strong>");
        escaped = Regex.Replace(escaped, @"\*(.+?)\*", "<em>$1</em>");
        escaped = Regex.Replace(escaped, @"`(.+?)`", "<code>$1</code>");
        sb.Append("<p>").Append(escaped).Append("</p>");
      }
    }
    return sb.ToString();
  }

  static string BuildCfHtml(string fragmentHtml) {
    string prefix = "Version:0.9\r\nStartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n<html><body>\r\n<!--StartFragment-->";
    string suffix = "<!--EndFragment-->\r\n</body></html>";
    byte[] preBytes = Encoding.UTF8.GetBytes(prefix);
    byte[] fragBytes = Encoding.UTF8.GetBytes(fragmentHtml ?? "");
    byte[] sufBytes = Encoding.UTF8.GetBytes(suffix);
    int startHtml = prefix.IndexOf("<html>");
    int startFrag = preBytes.Length;
    int endFrag = startFrag + fragBytes.Length;
    int endHtml = endFrag + sufBytes.Length;
    string header = String.Format("Version:0.9\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n<html><body>\r\n<!--StartFragment-->",
      startHtml, endHtml, startFrag, endFrag);
    return header + (fragmentHtml ?? "") + suffix;
  }

  static void RunSta(ThreadStart action) {
    Exception failure = null;
    Thread t = new Thread(delegate() {
      try { action(); } catch (Exception ex) { failure = ex; }
    });
    t.SetApartmentState(ApartmentState.STA);
    t.IsBackground = true;
    t.Start();
    if (!t.Join(12000)) throw new CuaError("timeout", "Clipboard operation timed out.");
    if (failure != null) throw failure;
  }

  // Borrow the system clipboard on an STA thread, paste via Ctrl+V, and restore the user's previous clipboard formats.
  static Hashtable PasteText(IntPtr hwnd, AutomationElement target, CuaAction a) {
    if (String.IsNullOrEmpty(a.Text)) throw new CuaError("invalid_request", "paste requires non-empty text.");
    if (target != null && Secret(target.Current)) throw SecureField();
    Focus(hwnd);
    if (target != null) {
      try { target.SetFocus(); Thread.Sleep(80); }
      catch (Exception) { throw new CuaError("element_unfocusable", "That element cannot take keyboard focus. Click it, then paste without a ref."); }
    }
    if (FocusIsPassword()) throw SecureField();
    RunSta(delegate() {
      bool hadAnyFormat = false;
      int savedCount = 0;
      DataObject saved = new DataObject();
      List<IDisposable> savedDisposables = new List<IDisposable>();
      try {
        IDataObject cur = Clipboard.GetDataObject();
        if (cur != null) {
          string[] formats = cur.GetFormats(false);
          if (formats != null && formats.Length > 0) hadAnyFormat = true;
          if (formats != null) {
            for (int i = 0; i < formats.Length; i++) {
              string fmtName = formats[i];
              try {
                object val = cur.GetData(fmtName, false);
                if (val == null) continue;
                Image img = val as Image;
                if (img != null) {
                  Image cloned = (Image)img.Clone();
                  savedDisposables.Add(cloned);
                  saved.SetData(fmtName, false, cloned);
                  savedCount++;
                  continue;
                }
                MemoryStream ms = val as MemoryStream;
                if (ms != null) {
                  MemoryStream copy = new MemoryStream(ms.ToArray());
                  savedDisposables.Add(copy);
                  saved.SetData(fmtName, false, copy);
                  savedCount++;
                  continue;
                }
                if (val is string || val is string[] || val is byte[] || val is System.Collections.Specialized.StringCollection) {
                  saved.SetData(fmtName, false, val);
                  savedCount++;
                }
              } catch (Exception) { }
            }
          }
        }
      } catch (Exception) { }
      try {
        DataObject data = new DataObject();
        data.SetData(DataFormats.UnicodeText, true, a.Text);
        if (a.Format == "html") data.SetData(DataFormats.Html, BuildCfHtml(a.Text));
        else if (a.Format == "md") data.SetData(DataFormats.Html, BuildCfHtml(MarkdownToHtml(a.Text)));
        Clipboard.SetDataObject(data, true, 5, 40);
        List<INPUT> inputs = new List<INPUT>();
        inputs.Add(Key(0x11, 0, 0)); inputs.Add(Key(0x56, 0, 0));
        inputs.Add(Key(0x56, 0, 2)); inputs.Add(Key(0x11, 0, 2));
        Send(inputs);
        Thread.Sleep(180);
      } finally {
        try {
          if (savedCount > 0) {
            Clipboard.SetDataObject(saved, true, 5, 40);
          } else if (!hadAnyFormat) {
            Clipboard.Clear();
          }
        } catch (Exception) { }
        for (int i = 0; i < savedDisposables.Count; i++) {
          try { savedDisposables[i].Dispose(); } catch (Exception) { }
        }
      }
    });
    SettleAfterAction(hwnd);
    return Done(hwnd, target, "input");
  }

  public static Hashtable ReadClipboard() {
    string text = "";
    RunSta(delegate() {
      try {
        if (Clipboard.ContainsText(TextDataFormat.UnicodeText)) text = Clipboard.GetText(TextDataFormat.UnicodeText);
        else if (Clipboard.ContainsText()) text = Clipboard.GetText();
      } catch (Exception) { }
    });
    Hashtable res = new Hashtable();
    res["text"] = text ?? "";
    return res;
  }

  public static Hashtable WriteClipboard(string text) {
    string value = text ?? "";
    RunSta(delegate() {
      if (value.Length == 0) { Clipboard.Clear(); return; }
      DataObject data = new DataObject();
      data.SetData(DataFormats.UnicodeText, true, value);
      Clipboard.SetDataObject(data, true, 5, 40);
    });
    Hashtable res = new Hashtable();
    res["ok"] = true;
    res["characters"] = value.Length;
    return res;
  }

  static int CountTextElements(string value) {
    if (String.IsNullOrEmpty(value)) return 0;
    int count = 0;
    System.Globalization.TextElementEnumerator e = System.Globalization.StringInfo.GetTextElementEnumerator(value);
    while (e.MoveNext()) count++;
    return count;
  }

  static Hashtable SelectTextRange(IntPtr hwnd, AutomationElement target, CuaAction a) {
    if (target == null) throw new CuaError("invalid_request", "select_text requires a ref from os_snapshot.");
    if (Secret(target.Current)) throw SecureField();
    string query = a.Text ?? "";
    if (query.Length == 0) throw new CuaError("invalid_request", "select_text requires non-empty text.");
    string prefix = a.Prefix ?? "", suffix = a.Suffix ?? "";
    string needle = prefix + query + suffix;
    object textPat = null, valPat = null;
    string fullText = null;
    if (target.TryGetCurrentPattern(TextPattern.Pattern, out textPat)) {
      try { fullText = ((TextPattern)textPat).DocumentRange.GetText(-1); } catch (Exception) { }
    }
    if (fullText == null && target.TryGetCurrentPattern(ValuePattern.Pattern, out valPat)) {
      try { fullText = ((ValuePattern)valPat).Current.Value; } catch (Exception) { }
    }
    if (fullText == null) throw new CuaError("not_selectable", "This element does not expose text for selection.");
    List<int> hits = new List<int>();
    int searchFrom = 0;
    while (searchFrom <= fullText.Length - needle.Length) {
      int at = fullText.IndexOf(needle, searchFrom, StringComparison.Ordinal);
      if (at < 0) break;
      hits.Add(at);
      searchFrom = at + Math.Max(1, needle.Length);
    }
    if (hits.Count == 0) throw new CuaError("not_selectable", "The requested text was not found in this element.");
    if (hits.Count > 1) throw new CuaError("not_selectable", "The requested text appears " + hits.Count + " times here; supply prefix or suffix to identify one match.");
    int start = hits[0] + prefix.Length;
    int end = start + query.Length;
    string mode = String.IsNullOrEmpty(a.SelectionType) ? "text" : a.SelectionType;
    int selStart = mode == "cursor_after" ? end : start;
    int selEnd = mode == "cursor_before" ? start : end;
    try { target.SetFocus(); Thread.Sleep(50); } catch (Exception) { }
    bool selected = false;
    if (textPat != null) {
      try {
        TextPattern tp = (TextPattern)textPat;
        TextPatternRange found = tp.DocumentRange.FindText(needle, false, false);
        if (found != null) {
          if (prefix.Length > 0) {
            TextPatternRange prefixRange = found.FindText(prefix, false, false);
            if (prefixRange != null) found.MoveEndpointByRange(TextPatternRangeEndpoint.Start, prefixRange, TextPatternRangeEndpoint.End);
            else found.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, CountTextElements(prefix));
          }
          if (suffix.Length > 0) {
            TextPatternRange suffixRange = found.FindText(suffix, true, false);
            if (suffixRange != null) found.MoveEndpointByRange(TextPatternRangeEndpoint.End, suffixRange, TextPatternRangeEndpoint.Start);
            else found.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, -CountTextElements(suffix));
          }
          if (mode == "cursor_before") found.MoveEndpointByRange(TextPatternRangeEndpoint.End, found, TextPatternRangeEndpoint.Start);
          else if (mode == "cursor_after") found.MoveEndpointByRange(TextPatternRangeEndpoint.Start, found, TextPatternRangeEndpoint.End);
          found.Select();
          selected = true;
        }
      } catch (Exception) { }
    }
    if (!selected) {
      int nativeHwnd = 0;
      try { nativeHwnd = target.Current.NativeWindowHandle; } catch (Exception) { }
      if (nativeHwnd != 0) {
        SendMessage(new IntPtr(nativeHwnd), 0x00B1, new IntPtr(selStart), new IntPtr(selEnd));
        selected = true;
      }
    }
    if (!selected) throw new CuaError("not_selectable", "This control refused programmatic text selection.");
    SettleAfterAction(hwnd);
    return Done(hwnd, target, "ui_automation");
  }

  static Hashtable PerformSecondaryAction(IntPtr hwnd, Hashtable bounds, AutomationElement target, string actionName, string strategy) {
    if (target == null) throw new CuaError("invalid_request", "perform_action requires a ref from os_snapshot.");
    if (String.IsNullOrEmpty(actionName)) throw new CuaError("invalid_request", "perform_action requires an action name.");
    if (!target.Current.IsEnabled) throw new CuaError("element_disabled", "That element is disabled.");
    object pattern;
    ThreadStart call = null;
    if (actionName == "invoke" && target.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
      InvokePattern p = (InvokePattern)pattern; call = delegate() { p.Invoke(); };
    } else if (actionName == "toggle" && target.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) {
      TogglePattern p = (TogglePattern)pattern; call = delegate() { p.Toggle(); };
    } else if (actionName == "select" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      SelectionItemPattern p = (SelectionItemPattern)pattern; call = delegate() { p.Select(); };
    } else if (actionName == "add_to_selection" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      SelectionItemPattern p = (SelectionItemPattern)pattern; call = delegate() { p.AddToSelection(); };
    } else if (actionName == "remove_from_selection" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      SelectionItemPattern p = (SelectionItemPattern)pattern; call = delegate() { p.RemoveFromSelection(); };
    } else if ((actionName == "expand" || actionName == "collapse") && target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      ExpandCollapsePattern p = (ExpandCollapsePattern)pattern;
      if (p.Current.ExpandCollapseState == ExpandCollapseState.LeafNode) throw new CuaError("action_unavailable", "Element does not support " + actionName + ".");
      call = actionName == "expand" ? (ThreadStart)delegate() { p.Expand(); } : (ThreadStart)delegate() { p.Collapse(); };
    } else if (actionName == "scroll_into_view" && target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) {
      ScrollItemPattern p = (ScrollItemPattern)pattern; call = delegate() { p.ScrollIntoView(); };
    } else if (actionName == "focus") {
      if (!target.Current.IsKeyboardFocusable) throw new CuaError("element_unfocusable", "That element cannot take keyboard focus.");
      try { SetForegroundWindow(hwnd); } catch (Exception) { }
      target.SetFocus();
      SettleAfterAction(hwnd);
      return Done(hwnd, target, "ui_automation");
    } else if (actionName == "context_menu") {
      if (strategy == "a11y") throw new CuaError("action_unavailable", "UI Automation does not support context_menu without synthetic input. Use strategy auto or event.");
      POINT pt = ScreenPoint(hwnd, bounds, target, 0, 0);
      Focus(hwnd);
      if (!HitsElement(new System.Windows.Point(pt.X, pt.Y), target)) throw new CuaError("target_moved", "Another element is at that element's position. Run os_snapshot again.");
      if (GetAncestor(WindowFromPoint(pt), 2) != hwnd) throw new CuaError("point_covered", "The point is covered or belongs to another window.");
      SetCursorPos(pt.X, pt.Y);
      Thread.Sleep(30);
      List<INPUT> inputs = new List<INPUT>();
      inputs.Add(Mouse(0x0008u, 0)); inputs.Add(Mouse(0x0010u, 0));
      Send(inputs);
      SettleAfterAction(hwnd);
      return Done(hwnd, target, "input");
    }
    if (call == null) throw new CuaError("action_unavailable", "Element does not advertise or support action '" + actionName + "'.");
    string beforeFp = WindowFingerprint(hwnd, target);
    bool finished;
    try {
      finished = CallPattern(call);
    } catch (CuaError err) {
      if (err.Code == "os_cua_action_unavailable" && actionName == "invoke" && strategy != "a11y") {
        Hashtable bm = TryBmClick(hwnd, target, beforeFp);
        if (bm != null) return bm;
      }
      throw;
    }
    if (finished) SettleAfterAction(hwnd, target, beforeFp); else Thread.Sleep(50);
    Hashtable result = Done(hwnd, target, "ui_automation");
    if (!finished) result["pending"] = true;
    return result;
  }

  static Hashtable TryScrollByPattern(IntPtr hwnd, AutomationElement target, int deltaX, int deltaY) {
    if (target == null) return null;
    TreeWalker walker = TreeWalker.ControlViewWalker;
    AutomationElement cur = target;
    for (int depth = 0; cur != null && depth < 4; depth++) {
      object pattern;
      if (cur.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)) {
        ScrollPattern sp = (ScrollPattern)pattern;
        bool canV = deltaY != 0 && sp.Current.VerticallyScrollable;
        bool canH = deltaX != 0 && sp.Current.HorizontallyScrollable;
        if (canV || canH) {
          ScrollAmount vAmt = !canV ? ScrollAmount.NoAmount : deltaY < 0 ? (Math.Abs(deltaY) >= 240 ? ScrollAmount.LargeDecrement : ScrollAmount.SmallDecrement) : (Math.Abs(deltaY) >= 240 ? ScrollAmount.LargeIncrement : ScrollAmount.SmallIncrement);
          ScrollAmount hAmt = !canH ? ScrollAmount.NoAmount : deltaX < 0 ? (Math.Abs(deltaX) >= 240 ? ScrollAmount.LargeDecrement : ScrollAmount.SmallDecrement) : (Math.Abs(deltaX) >= 240 ? ScrollAmount.LargeIncrement : ScrollAmount.SmallIncrement);
          sp.Scroll(hAmt, vAmt);
          SettleAfterAction(hwnd);
          return Done(hwnd, target, "ui_automation");
        }
      }
      try { cur = walker.GetParent(cur); } catch (Exception) { break; }
    }
    return null;
  }

  static INPUT Mouse(uint flags, int data) { INPUT input = new INPUT(); input.type = 0; input.u.mi.dwFlags = flags; input.u.mi.mouseData = unchecked((uint)data); return input; }
  static INPUT MoveTo(int x, int y) {
    // Absolute over the whole virtual desktop, so a drag lands on any monitor.
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(2, GetSystemMetrics(78)), vh = Math.Max(2, GetSystemMetrics(79));
    INPUT input = Mouse(0x0001 | 0x8000 | 0x4000, 0);
    input.u.mi.dx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1)); input.u.mi.dy = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
    return input;
  }
  static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT input = new INPUT(); input.type = 1; input.u.ki.wVk = vk; input.u.ki.wScan = scan; input.u.ki.dwFlags = flags; return input; }
  static void Send(List<INPUT> inputs) {
    INPUT[] batch = inputs.ToArray();
    if (SendInput((uint)batch.Length, batch, Marshal.SizeOf(typeof(INPUT))) != batch.Length)
      throw new CuaError("input_blocked", "Windows blocked synthetic input. A window running as administrator, or a secure desktop, cannot be driven.");
  }

  static void Focus(IntPtr hwnd) {
    uint targetPid = 0;
    GetWindowThreadProcessId(hwnd, out targetPid);
    if (IsTargetElevated(targetPid)) {
      throw new CuaError("input_blocked", "The target window runs elevated/administrator and cannot be driven.");
    }
    if (GetForegroundWindow() != hwnd) {
      SetForegroundWindow(hwnd);
      for (int i = 0; i < 8 && GetForegroundWindow() != hwnd; i++) Thread.Sleep(15);
    }
    if (GetForegroundWindow() != hwnd) {
      // Fallback: an ALT tap lifts the foreground lock for a background process; ignore UIPI errors if another elevated window is currently in front.
      try {
        List<INPUT> alt = new List<INPUT>(); alt.Add(Key(0x12, 0, 0)); alt.Add(Key(0x12, 0, 2)); Send(alt);
      } catch (Exception) { }
      SetForegroundWindow(hwnd);
      for (int i = 0; i < 15 && GetForegroundWindow() != hwnd; i++) Thread.Sleep(15);
    }
    if (GetForegroundWindow() != hwnd) {
      Hashtable dialog = ModalDialog(hwnd);
      if (dialog != null) throw DialogOpen(dialog);
      throw new CuaError("window_not_focused", "The target window could not be focused. Check for a modal dialog or choose another visible window.");
    }
  }

  static readonly Dictionary<string, ushort> Named = new Dictionary<string, ushort> {
    { "enter", 0x0D }, { "tab", 0x09 }, { "esc", 0x1B }, { "escape", 0x1B }, { "backspace", 0x08 }, { "delete", 0x2E }, { "up", 0x26 }, { "down", 0x28 },
    { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "space", 0x20 }, { "insert", 0x2D },
    { "f1", 0x70 }, { "f2", 0x71 }, { "f3", 0x72 }, { "f4", 0x73 }, { "f5", 0x74 }, { "f6", 0x75 }, { "f7", 0x76 }, { "f8", 0x77 }, { "f9", 0x78 }, { "f10", 0x79 }, { "f11", 0x7A }, { "f12", 0x7B },
    { "apps", 0x5D } };
  static readonly Dictionary<string, ushort> Modifiers = new Dictionary<string, ushort> { { "ctrl", 0x11 }, { "alt", 0x12 }, { "shift", 0x10 }, { "cmd", 0x5B } };
  static List<ushort> Held(string[] modifiers) {
    List<ushort> held = new List<ushort>();
    if (modifiers != null) foreach (string name in modifiers) { ushort code; if (Modifiers.TryGetValue(name, out code) && !held.Contains(code)) held.Add(code); }
    return held;
  }
  static void Press(List<ushort> held, bool down) {
    if (held.Count == 0) return;
    List<INPUT> keys = new List<INPUT>();
    if (down) foreach (ushort code in held) keys.Add(Key(code, 0, 0));
    else for (int i = held.Count - 1; i >= 0; i--) keys.Add(Key(held[i], 0, 2));
    Send(keys);
    Thread.Sleep(5);
  }

  // A pointer point in screen coordinates: the ref's centre, or the given window point; it must lie inside the
  // window and not be covered by another window.
  static POINT ScreenPoint(IntPtr hwnd, Hashtable bounds, AutomationElement element, int x, int y) {
    if (element != null) {
      System.Windows.Rect box = element.Current.BoundingRectangle;
      if (box.IsEmpty || element.Current.IsOffscreen) throw new CuaError("element_offscreen", "That element is not on screen. Scroll it into view and run os_snapshot again.");
      x = (int)(box.X + box.Width / 2) - (int)bounds["x"]; y = (int)(box.Y + box.Height / 2) - (int)bounds["y"];
    }
    if (x < 0 || y < 0 || x >= (int)bounds["w"] || y >= (int)bounds["h"]) throw new CuaError("point_outside_window", "The pointer coordinates are outside the target window.");
    POINT point = new POINT(); point.X = (int)bounds["x"] + x; point.Y = (int)bounds["y"] + y;
    return point;
  }

  // `lent`: the request comes from the one plugin the person allowed to work browser windows (platform.ts, AdapterScope).
  static void CheckWindowGuards(IntPtr hwnd, string app, bool pointer, bool lent) {
    uint pid = 0;
    GetWindowThreadProcessId(hwnd, out pid);
    if (IsTargetElevated(pid)) throw new CuaError("input_blocked", "The target window runs elevated/administrator and cannot be driven.");
    if (String.IsNullOrEmpty(app) && pid > 0) {
      try { using (Process proc = Process.GetProcessById((int)pid)) { app = proc.ProcessName; } } catch (Exception) { }
    }
    if (!lent && Browsers.Contains(app ?? "")) throw new CuaError("app_restricted", "Browser windows are read-only for OS Computer Use. Use the browser tools for web pages.");
    if ((Terminals.Contains(app ?? "") || TerminalClasses.Contains(ClassOf(hwnd))) && !pointer) throw new CuaError("app_restricted", "Terminal windows accept clicks and scrolling only. Use the shell tool to run commands.");
    Hashtable dialog = ModalDialog(hwnd);
    if (dialog != null) throw DialogOpen(dialog);
  }

  public static Hashtable Input(CuaAction a) {
    string type = a.Type ?? "";
    if (type == "wait") {
      int ms = Math.Max(50, Math.Min(20000, a.WaitMs > 0 ? a.WaitMs : 1000));
      Thread.Sleep(ms);
      if (!String.IsNullOrEmpty(a.WindowId)) { Hashtable ww; IntPtr hw = Resolve(a.WindowId, out ww); return Done(hw, null, "ui_automation"); }
      Hashtable waited = new Hashtable(); waited["applied"] = true; waited["path"] = "ui_automation";
      return waited;
    }
    bool windowless = String.IsNullOrEmpty(a.WindowId) && (type == "mouse_move" || type == "mouse_down" || type == "mouse_up");
    if (windowless) {
      if (a.Strategy == "a11y") throw new CuaError("action_unavailable", "UI Automation does not support synthetic pointer actions. Use strategy auto or event.");
      POINT targetPt = new POINT();
      if (a.HasPoint) { targetPt.X = a.X; targetPt.Y = a.Y; }
      else if (!GetCursorPos(out targetPt)) throw new CuaError("point_offscreen", "Cursor position is unavailable.");
      IntPtr hitHwnd = WindowFromPoint(targetPt);
      IntPtr rootHwnd = hitHwnd != IntPtr.Zero ? GetAncestor(hitHwnd, 2) : IntPtr.Zero;
      if (rootHwnd == IntPtr.Zero) rootHwnd = hitHwnd;
      if (rootHwnd != IntPtr.Zero) CheckWindowGuards(rootHwnd, null, true, a.Browsers);
      List<ushort> heldDirect = Held(a.Modifiers);
      if (type == "mouse_move") {
        if (a.HasPoint) {
          Press(heldDirect, true);
          try {
            if (!SetCursorPos(a.X, a.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
            Thread.Sleep(25);
          } finally { Press(heldDirect, false); }
        }
      } else {
        if (a.HasPoint) {
          if (!SetCursorPos(a.X, a.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
          Thread.Sleep(25);
        }
        uint down = a.Button == "right" ? 0x0008u : a.Button == "middle" ? 0x0020u : 0x0002u;
        uint flag = type == "mouse_down" ? down : (down << 1);
        List<INPUT> btn = new List<INPUT>(); btn.Add(Mouse(flag, 0));
        Press(heldDirect, true);
        try { Send(btn); } finally { Press(heldDirect, false); }
      }
      Hashtable doneDirect = new Hashtable(); doneDirect["applied"] = true; doneDirect["path"] = "input";
      return doneDirect;
    }
    Hashtable window; IntPtr hwnd = Resolve(a.WindowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    string app = (string)window["app"] ?? "";
    bool pointer = type == "click" || type == "double_click" || type == "scroll" || type == "drag" || type == "mouse_move" || type == "mouse_down" || type == "mouse_up";
    CheckWindowGuards(hwnd, app, pointer, a.Browsers);
    // Points taken from a screenshot are stale once the window has moved or changed size.
    if (a.HasExpect && ((int)bounds["x"] != a.ExpectX || (int)bounds["y"] != a.ExpectY || (int)bounds["w"] != a.ExpectW || (int)bounds["h"] != a.ExpectH))
      throw new CuaError("frame_stale", "The window has moved or changed size since that screenshot. Take a new os_screenshot (or use a ref from os_snapshot) and try again.");
    AutomationElement target = String.IsNullOrEmpty(a.Rid) ? null : FindElement(hwnd, a.Rid);
    // What the caller judged by its name must still go by that name.
    if (target != null && !String.IsNullOrEmpty(a.Label) && Clip(target.Current.Name, 120).Trim() != a.Label) throw new CuaError("element_changed", "That element changed its name meanwhile. Read the window again.");
    if (type == "set_value" || type == "select" || type == "select_text" || type == "perform_action") {
      if (target == null) throw new CuaError("invalid_request", "A ref from os_snapshot is required for " + type + ".");
      if (type == "set_value") return SetValue(hwnd, target, a.Text);
      if (type == "select") return SelectOption(hwnd, target, a.Option);
      if (type == "select_text") return SelectTextRange(hwnd, target, a);
      return PerformSecondaryAction(hwnd, bounds, target, a.ActionName, a.Strategy);
    }
    if (type == "paste") {
      if (a.Strategy == "a11y") throw new CuaError("action_unavailable", "UI Automation does not support clipboard paste. Use set_value or strategy auto or event.");
      return PasteText(hwnd, target, a);
    }
    if (type == "scroll" && !String.IsNullOrEmpty(a.Direction)) {
      double pages = a.Pages > 0 ? Math.Min(20.0, Math.Max(0.1, a.Pages)) : 1.0;
      int px = (int)Math.Round(pages * 360.0);
      if (a.Direction == "up") { a.DeltaY = -px; a.DeltaX = 0; }
      else if (a.Direction == "down") { a.DeltaY = px; a.DeltaX = 0; }
      else if (a.Direction == "left") { a.DeltaX = -px; a.DeltaY = 0; }
      else if (a.Direction == "right") { a.DeltaX = px; a.DeltaY = 0; }
    }
    List<ushort> held = Held(a.Modifiers);
    bool plainClick = type == "click" && (String.IsNullOrEmpty(a.Button) || a.Button == "left") && a.Count <= 1 && held.Count == 0;
    // A ref click goes through UI Automation first: no foreground needed, and a covered element still works.
    // Chromium-based windows accept such calls without acting on them, so they get real input.
    bool chromium = ClassOf(hwnd).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal);
    if (target != null && plainClick && a.Strategy != "event" && !chromium) {
      Hashtable done = ClickByPattern(hwnd, target, a.Strategy);
      if (done != null) return done;
    }
    // ctrl+click on a list item adds it to (or takes it out of) the selection through UI Automation: list item
    // rectangles are not reliable enough for a pixel click once a list has scrolled.
    object multi;
    if (target != null && type == "click" && a.Strategy != "event" && !chromium && held.Count == 1 && held[0] == 0x11 && (String.IsNullOrEmpty(a.Button) || a.Button == "left") && a.Count <= 1
      && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out multi)) return SelectItem(hwnd, target, (SelectionItemPattern)multi, held);
    if (type == "scroll" && target != null && a.Strategy != "event") {
      Hashtable scrolled = TryScrollByPattern(hwnd, target, a.DeltaX, a.DeltaY);
      if (scrolled != null) return scrolled;
    }
    if (a.Strategy == "a11y") throw new CuaError("action_unavailable", "UI Automation offers no way to do that on this element. Use strategy auto or event.");
    POINT from = new POINT();
    if (pointer) {
      if (target != null && type == "click") {
        AutomationElement.AutomationElementInformation info = target.Current;
        System.Windows.Rect box = info.BoundingRectangle;
        // A list or tree item scrolled out of view is chosen through UI Automation (scrolled into view and
        // selected, or added to the selection for ctrl+click), not by a pixel click: right after scrolling,
        // item rectangles do not reliably match what is drawn.
        object selectable;
        if ((box.IsEmpty || info.IsOffscreen) && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out selectable)) return SelectItem(hwnd, target, (SelectionItemPattern)selectable, held);
      }
      if ((type != "mouse_down" && type != "mouse_up") || a.HasPoint) from = ScreenPoint(hwnd, bounds, target, a.X, a.Y);
    }
    if (target != null && type == "text" && Secret(target.Current)) throw SecureField();
    if (target != null && type == "key" && Secret(target.Current)) {
      string k = a.Key ?? "";
      bool isChar = k.Length == 1 && (held.Count == 0 || (held.Count == 1 && held[0] == 0x10));
      if (isChar || IsPasteKey(k, held)) throw SecureField();
    }
    Focus(hwnd);
    if (pointer && ((type != "mouse_down" && type != "mouse_up") || a.HasPoint)) {
      // With the window in front, the point must land on the ref's element (or a part of it), never on a
      // neighbour that moved into its place or on something covering it.
      if (target != null && !HitsElement(new System.Windows.Point(from.X, from.Y), target)) {
        object item;
        if (type == "click" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out item)) return SelectItem(hwnd, target, (SelectionItemPattern)item, held);
        throw new CuaError("target_moved", "Another element is at that element's position (it may be covered or still moving). Run os_snapshot again.");
      }
      IntPtr under = GetAncestor(WindowFromPoint(from), 2);
      if (under != hwnd) throw new CuaError("point_covered", "The point is covered or belongs to another window. Inspect the target again.");
    }
    // A key or text with a ref goes to that element: give it keyboard focus first.
    if (target != null && (type == "key" || type == "text")) { try { target.SetFocus(); Thread.Sleep(80); } catch (Exception) { throw new CuaError("element_unfocusable", "That element cannot take keyboard focus. Click it, then send this without a ref."); } }
    if (type == "text") return TypeText(hwnd, target, a.Text ?? "");
    if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus before input. Observe the desktop again.");
    if (type == "key") PressKey(hwnd, a, held);
    else if (type == "drag") Drag(hwnd, bounds, from, a, held);
    else if (type == "mouse_move") {
      if (!SetCursorPos(from.X, from.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
      Thread.Sleep(25);
    } else if (type == "mouse_down" || type == "mouse_up") {
      if (a.HasPoint) {
        if (!SetCursorPos(from.X, from.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
        Thread.Sleep(25);
      }
      uint down = a.Button == "right" ? 0x0008u : a.Button == "middle" ? 0x0020u : 0x0002u;
      uint flag = type == "mouse_down" ? down : (down << 1);
      List<INPUT> inputs = new List<INPUT>(); inputs.Add(Mouse(flag, 0));
      Press(held, true);
      try { Send(inputs); } finally { Press(held, false); }
    } else {
      if (!SetCursorPos(from.X, from.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
      Thread.Sleep(30);
      List<INPUT> inputs = new List<INPUT>();
      if (type == "scroll") {
        // Positive deltaY scrolls down and positive deltaX right; one wheel notch (120) is about 100 points.
        if (a.DeltaY != 0) inputs.Add(Mouse(0x0800, (int)Math.Round(-a.DeltaY * 1.2)));
        if (a.DeltaX != 0) inputs.Add(Mouse(0x01000, (int)Math.Round(a.DeltaX * 1.2)));
      } else {
        uint down = a.Button == "right" ? 0x0008u : a.Button == "middle" ? 0x0020u : 0x0002u, up = down << 1;
        int presses = type == "double_click" ? 2 : Math.Max(1, Math.Min(3, a.Count));
        for (int i = 0; i < presses; i++) { inputs.Add(Mouse(down, 0)); inputs.Add(Mouse(up, 0)); }
      }
      Press(held, true);
      try { Send(inputs); } finally { Press(held, false); }
    }
    SettleAfterAction(hwnd);
    return Done(hwnd, target, "input");
  }

  // A list item chosen through UI Automation; with ctrl it joins the selection instead of replacing it.
  static Hashtable SelectItem(IntPtr hwnd, AutomationElement target, SelectionItemPattern item, List<ushort> held) {
    object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
    if (held.Contains(0x11)) { if (item.Current.IsSelected) item.RemoveFromSelection(); else item.AddToSelection(); }
    else item.Select();
    SettleAfterAction(hwnd);
    return Done(hwnd, target, "ui_automation");
  }

  static bool IsPasteKey(string key, List<ushort> held) {
    if (String.IsNullOrEmpty(key) || held == null || held.Count == 0) return false;
    bool hasCtrl = held.Contains(0x11), hasShift = held.Contains(0x10), hasAlt = held.Contains(0x12), hasCmd = held.Contains(0x5B);
    if (String.Equals(key, "v", StringComparison.OrdinalIgnoreCase) && (hasCtrl || hasCmd) && !hasAlt) return true;
    if (String.Equals(key, "insert", StringComparison.OrdinalIgnoreCase) && hasShift && !hasCtrl && !hasAlt && !hasCmd) return true;
    return false;
  }

  static void PressKey(IntPtr hwnd, CuaAction a, List<ushort> held) {
    ushort vk; bool shift = false;
    string key = a.Key ?? "";
    if (IsPasteKey(key, held) && FocusIsPassword()) throw SecureField();
    if (!Named.TryGetValue(key, out vk)) {
      if (key.Length != 1) throw new CuaError("invalid_request", "Use a named or single key for key input. Use text for Unicode characters.");
      // A character key into a password field is typing a credential.
      if ((held.Count == 0 || (held.Count == 1 && held[0] == 0x10)) && FocusIsPassword()) throw SecureField();
      short scan = VkKeyScan(key[0]);
      if (scan == -1) throw new CuaError("invalid_request", "That key is not on the current keyboard layout. Use text for Unicode characters.");
      vk = (ushort)(scan & 0xFF); shift = (scan & 0x100) != 0;
    }
    List<ushort> all = new List<ushort>(held);
    if (shift && !all.Contains(0x10)) all.Add(0x10);
    if (a.HoldMs > 0) {
      int hold = Math.Min(10000, Math.Max(50, a.HoldMs));
      List<INPUT> down = new List<INPUT>();
      foreach (ushort code in all) down.Add(Key(code, 0, 0));
      down.Add(Key(vk, 0, 0));
      Send(down);
      try {
        int elapsed = 0;
        while (elapsed < hold) {
          int slice = Math.Min(50, hold - elapsed);
          Thread.Sleep(slice);
          elapsed += slice;
          if (GetForegroundWindow() != hwnd) throw new CuaError("typing_interrupted", "The target window lost focus while holding the key.");
        }
      } finally {
        List<INPUT> up = new List<INPUT>();
        up.Add(Key(vk, 0, 2));
        for (int i = all.Count - 1; i >= 0; i--) up.Add(Key(all[i], 0, 2));
        try { Send(up); } catch (Exception) { }
      }
      return;
    }
    int times = Math.Max(1, Math.Min(50, a.Repeat));
    for (int n = 0; n < times; n++) {
      if (n > 0) {
        Thread.Sleep(15);
        if (GetForegroundWindow() != hwnd) throw new CuaError("typing_interrupted", "The target window lost focus after " + n + " of " + times + " key presses.");
      }
      List<INPUT> inputs = new List<INPUT>();
      foreach (ushort code in all) inputs.Add(Key(code, 0, 0));
      inputs.Add(Key(vk, 0, 0)); inputs.Add(Key(vk, 0, 2));
      for (int i = all.Count - 1; i >= 0; i--) inputs.Add(Key(all[i], 0, 2));
      Send(inputs);
    }
  }

  // Press at the start, move in steps (so the app sees a drag, not a jump), release at the end.
  static void Drag(IntPtr hwnd, Hashtable bounds, POINT from, CuaAction a, List<ushort> held) {
    AutomationElement toElement = String.IsNullOrEmpty(a.ToRid) ? null : FindElement(hwnd, a.ToRid);
    POINT to = ScreenPoint(hwnd, bounds, toElement, a.ToX, a.ToY);
    if (!SetCursorPos(from.X, from.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
    Thread.Sleep(30);
    if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus before drag. Observe the desktop again.");
    Press(held, true);
    bool mouseDown = false;
    try {
      List<INPUT> down = new List<INPUT>(); down.Add(MoveTo(from.X, from.Y)); down.Add(Mouse(0x0002, 0)); Send(down);
      mouseDown = true;
      Thread.Sleep(35);
      const int steps = 12;
      for (int i = 1; i <= steps; i++) {
        if (GetForegroundWindow() != hwnd) throw new CuaError("typing_interrupted", "The target window lost focus during drag.");
        List<INPUT> move = new List<INPUT>(); move.Add(MoveTo(from.X + (to.X - from.X) * i / steps, from.Y + (to.Y - from.Y) * i / steps)); Send(move);
        Thread.Sleep(25);
      }
      List<INPUT> up = new List<INPUT>(); up.Add(Mouse(0x0004, 0)); Send(up);
      mouseDown = false;
    } finally {
      if (mouseDown) {
        try { List<INPUT> up = new List<INPUT>(); up.Add(Mouse(0x0004, 0)); Send(up); } catch (Exception) { }
      }
      try { Press(held, false); } catch (Exception) { }
    }
    Thread.Sleep(40);
  }

  // KEYEVENTF_UNICODE delivers each UTF-16 unit without depending on the keyboard layout. Small chunks with a
  // short pause keep slower applications from dropping characters; a surrogate pair is never split. SendInput
  // returns before the app has read the keys, so the read-back waits in proportion to the text.
  static Hashtable TypeText(IntPtr hwnd, AutomationElement target, string value) {
    if (FocusIsPassword()) throw SecureField();
    if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus before input. Observe the desktop again.");
    for (int start = 0; start < value.Length; ) {
      int end = Math.Min(start + TextChunk, value.Length);
      if (end < value.Length && Char.IsHighSurrogate(value[end - 1])) end++;
      List<INPUT> chunk = new List<INPUT>();
      for (int i = start; i < end; i++) { chunk.Add(Key(0, value[i], 4)); chunk.Add(Key(0, value[i], 4 | 2)); }
      if (GetForegroundWindow() != hwnd) {
        if (start == 0) throw new CuaError("window_not_focused", "The target window lost focus before input. Observe the desktop again.");
        throw new CuaError("typing_interrupted", "The target window lost focus while typing; part of the text was typed.");
      }
      Send(chunk);
      start = end;
      if (start < value.Length) Thread.Sleep(10);
    }
    Thread.Sleep(Math.Min(3000, Math.Max(250, value.Length * 20)));
    return Done(hwnd, target, "input");
  }

  /// An open window of this program, by the name of its program or the end of its title ("Untitled - Notepad"), brought to the
  /// front. Null: there is none, or it does not come.
  public static Hashtable Raise(string name) {
    Hashtable best = null;
    foreach (object row in Windows(null, true)) {
      Hashtable window = (Hashtable)row; string title = (string)window["title"];
      if (!String.Equals((string)window["app"], name, StringComparison.OrdinalIgnoreCase) && !String.Equals(title, name, StringComparison.OrdinalIgnoreCase) && !title.EndsWith(" - " + name, StringComparison.OrdinalIgnoreCase)) continue;
      if (best == null || (bool)window["focused"] || best.ContainsKey("minimized") && !window.ContainsKey("minimized")) best = window;
    }
    if (best == null) return null;
    IntPtr hwnd = new IntPtr(Int64.Parse((string)best["id"]));
    if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); Thread.Sleep(200); }
    try { Focus(hwnd); } catch (CuaError) { return null; }
    return Describe(hwnd, GetForegroundWindow(), false);
  }
  /// A window that was there before and came to the front since `front` was: a program that runs only once does that.
  public static object[] Came(string[] before, int timeoutMs, long front) {
    HashSet<string> known = new HashSet<string>(before ?? new string[0]); Stopwatch clock = Stopwatch.StartNew(); List<object> found = new List<object>();
    while (clock.ElapsedMilliseconds < timeoutMs && found.Count == 0) {
      Thread.Sleep(150);
      Hashtable came = null;
      foreach (object row in Windows()) { Hashtable window = (Hashtable)row; if (!known.Contains((string)window["id"])) found.Add(window); else if ((bool)window["focused"] && (string)window["id"] != front.ToString()) came = window; }
      if (found.Count == 0 && came != null && clock.ElapsedMilliseconds > 400) found.Add(came);
    }
    return found.ToArray();
  }
  public static long Front() { return GetForegroundWindow().ToInt64(); }

  // Windows that appeared after `before` (window ids), waiting up to `timeoutMs`; then a short settle so the
  // new window's tree is complete before it is read.
  public static object[] NewWindows(string[] before, int timeoutMs) {
    HashSet<string> known = new HashSet<string>(before ?? new string[0]);
    Stopwatch clock = Stopwatch.StartNew();
    List<object> found = new List<object>();
    while (clock.ElapsedMilliseconds < timeoutMs) {
      Thread.Sleep(500);
      foreach (object row in Windows()) { Hashtable window = (Hashtable)row; if (!known.Contains((string)window["id"])) found.Add(window); }
      if (found.Count > 0) break;
    }
    if (found.Count > 0) Thread.Sleep(1000);
    return found.ToArray();
  }
}
