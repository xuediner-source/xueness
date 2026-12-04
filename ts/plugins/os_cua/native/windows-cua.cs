// Windows OS Computer Use: window listing, capture, UI Automation snapshots and one bounded input action.
// Loaded by windows-worker.ps1 (Add-Type, C# 5 for Windows PowerShell 5.1). Nothing here runs anything from a
// request: a request only names a window and one action.
//
// Several techniques follow ZCode's Computer Use design (zai-org/ZCode, Apache-2.0, docs/cua/*): element
// clicks through a UI Automation pattern ladder that needs no foreground, a bounded wait on a pattern call
// that a modal dialog keeps busy, modal dialogs reported by their owner, stale screenshot points refused,
// and a keyboard drain wait scaled to the text length.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public class CuaError : Exception {
  public string Code;
  public CuaError(string code, string message) : base(message) { Code = "os_cua_" + code; }
}

/// One input action as the plugin sends it (refs already resolved to runtime ids and window points).
public class CuaAction {
  public string Type, WindowId, Button, Key, Text, Rid, Option, ToRid, Strategy;
  public int X, Y, DeltaY, DeltaX, ToX, ToY, Count, Repeat;
  public string[] Modifiers;
  public bool HasExpect; public int ExpectX, ExpectY, ExpectW, ExpectH;
}

public static class Cua {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong32(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);

  const int MaxWindows = 64, MaxNodes = 150, MaxDepth = 12, MaxVisit = 3000, MaxPngBase64 = 1500000, MaxValue = 120, TextChunk = 32;
  // A pattern call that has not returned by then is left running (a modal dialog it opened keeps it busy).
  const int PatternWaitMs = 1500;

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
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return null;
    int cloaked;
    if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return null;
    if ((ExStyle(hwnd) & 0x80) != 0) return null;
    int length = GetWindowTextLength(hwnd);
    if (length <= 0) return null;
    RECT rect;
    if (!Bounds(hwnd, out rect)) return null;
    StringBuilder title = new StringBuilder(length + 1);
    GetWindowText(hwnd, title, title.Capacity);
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    string app = "";
    try { app = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    Hashtable bounds = new Hashtable();
    bounds["x"] = rect.Left; bounds["y"] = rect.Top; bounds["w"] = rect.Right - rect.Left; bounds["h"] = rect.Bottom - rect.Top;
    Hashtable row = new Hashtable();
    row["id"] = hwnd.ToInt64().ToString(); row["title"] = title.ToString(); row["app"] = app; row["bounds"] = bounds; row["focused"] = hwnd == foreground;
    return row;
  }

  public static object[] Windows() {
    List<object> rows = new List<object>();
    IntPtr foreground = GetForegroundWindow();
    EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
      Hashtable row = Describe(hwnd, foreground);
      if (row != null && rows.Count < MaxWindows) rows.Add(row);
      return true;
    }, IntPtr.Zero);
    if (rows.Count == 0 && GetSystemMetrics(0) <= 0) throw new CuaError("no_desktop", "There is no interactive Windows desktop. Unlock the local desktop and retry.");
    return rows.ToArray();
  }

  static IntPtr Resolve(string id, out Hashtable window) {
    long value;
    if (String.IsNullOrEmpty(id) || !Int64.TryParse(id, out value)) throw new CuaError("invalid_request", "A windowId from os_windows is required.");
    IntPtr hwnd = new IntPtr(value);
    window = IsWindow(hwnd) ? Describe(hwnd, GetForegroundWindow()) : null;
    if (window == null) throw new CuaError("window_changed", "The window has closed, been minimised or hidden. Run os_windows again.");
    return hwnd;
  }

  // A modal dialog the window owns: the window is disabled while the dialog (an enabled popup it owns) is up.
  static Hashtable ModalDialog(IntPtr hwnd) {
    if (IsWindowEnabled(hwnd)) return null;
    IntPtr popup = GetWindow(hwnd, 6);
    if (popup == IntPtr.Zero || popup == hwnd) return null;
    return Describe(popup, GetForegroundWindow());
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
        using (Graphics g = Graphics.FromImage(smaller)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(current, 0, 0, w, h); }
        if (current != bitmap) current.Dispose();
        current = smaller;
      }
    } finally { if (current != bitmap) current.Dispose(); }
    throw new CuaError("result_limit", "The screenshot exceeded its byte limit. Try capturing a smaller window.");
  }

  public static Hashtable Screenshot(string windowId) {
    RECT area; Bitmap bitmap = null;
    if (String.IsNullOrEmpty(windowId)) {
      int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
      if (w <= 0 || h <= 0) throw new CuaError("no_desktop", "The primary display is unavailable. Unlock the local desktop and retry.");
      area = new RECT(); area.Left = 0; area.Top = 0; area.Right = w; area.Bottom = h;
      bitmap = new Bitmap(w, h);
      using (Graphics g = Graphics.FromImage(bitmap)) g.CopyFromScreen(0, 0, 0, 0, new Size(w, h));
    } else {
      Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
      RECT full; GetWindowRect(hwnd, out full);
      Bounds(hwnd, out area);
      int fw = full.Right - full.Left, fh = full.Bottom - full.Top;
      Bitmap whole = new Bitmap(fw, fh);
      bool drawn;
      using (Graphics g = Graphics.FromImage(whole)) {
        IntPtr hdc = g.GetHdc();
        // PW_RENDERFULLCONTENT: the window draws itself, so a window covered by others is still captured.
        try { drawn = PrintWindow(hwnd, hdc, 2); } finally { g.ReleaseHdc(hdc); }
      }
      if (!drawn) {
        using (Graphics g = Graphics.FromImage(whole)) g.CopyFromScreen(full.Left, full.Top, 0, 0, new Size(fw, fh));
      }
      // Crop the invisible resize border so image points line up with the reported bounds.
      Rectangle crop = new Rectangle(area.Left - full.Left, area.Top - full.Top, area.Right - area.Left, area.Bottom - area.Top);
      crop.Intersect(new Rectangle(0, 0, fw, fh));
      bitmap = whole.Clone(crop, whole.PixelFormat);
      whole.Dispose();
    }
    try {
      int width, height;
      Hashtable bounds = new Hashtable();
      bounds["x"] = area.Left; bounds["y"] = area.Top; bounds["w"] = area.Right - area.Left; bounds["h"] = area.Bottom - area.Top;
      Hashtable result = new Hashtable();
      result["pngBase64"] = Encode(bitmap, out width, out height); result["width"] = width; result["height"] = height; result["bounds"] = bounds;
      return result;
    } finally { bitmap.Dispose(); }
  }

  static string Clip(string value, int limit) { if (String.IsNullOrEmpty(value)) return ""; value = value.Replace("\r", " ").Replace("\n", " "); return value.Length > limit ? value.Substring(0, limit) : value; }
  static string RoleOf(AutomationElement.AutomationElementInformation info) { return info.ControlType.ProgrammaticName.Replace("ControlType.", ""); }
  static string Number(double value) { return value.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture); }

  // State a text-only model needs to check its own work: field values (never a password field's), slider
  // positions, toggle, selection and expansion.
  static void AddState(AutomationElement element, AutomationElement.AutomationElementInformation info, string role, Hashtable node) {
    object pattern;
    if (role == "Edit" || role == "ComboBox" || role == "Spinner" || role == "Document") {
      if (info.IsPassword) node["password"] = true;
      else if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) { string value = Clip(((ValuePattern)pattern).Current.Value, MaxValue); if (value.Length > 0) node["value"] = value; }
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

  static string RuntimeIdOf(AutomationElement element) {
    int[] id = element.GetRuntimeId();
    string[] parts = new string[id.Length];
    for (int i = 0; i < id.Length; i++) parts[i] = id[i].ToString();
    return String.Join(".", parts);
  }

  // `filter` "interactive" keeps actionable controls and named text; structure in between is skipped and
  // its children rise to the nearest kept ancestor. "all" still skips unnamed layout containers. Every node
  // carries its UIA runtime id, from which the plugin gives it a ref that stays the same across snapshots.
  public static Hashtable Snapshot(string windowId, string filter) {
    Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    int originX = (int)bounds["x"], originY = (int)bounds["y"], width = (int)bounds["w"], height = (int)bounds["h"];
    bool interactive = filter == "interactive";
    AutomationElement root;
    try { root = AutomationElement.FromHandle(hwnd); }
    catch (Exception) { throw new CuaError("window_unresolved", "UI Automation could not read this window. Try another visible window."); }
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
          node["rid"] = RuntimeIdOf(element);
          // A password field shows its label (so the model can tell the person which field to fill), never its value.
          if (named) node["label"] = Clip(info.Name, 120);
          node["enabled"] = info.IsEnabled;
          System.Windows.Rect box = info.BoundingRectangle;
          if (!box.IsEmpty && !info.IsOffscreen) {
            int px = (int)(box.X + box.Width / 2) - originX, py = (int)(box.Y + box.Height / 2) - originY;
            if (px >= 0 && py >= 0 && px < width && py < height) { Hashtable point = new Hashtable(); point["x"] = px; point["y"] = py; node["point"] = point; }
          }
          try { AddState(element, info, role, node); } catch (Exception) { }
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

  static bool FocusIsPassword() {
    try { AutomationElement focused = AutomationElement.FocusedElement; return focused != null && focused.Current.IsPassword; } catch (Exception) { return false; }
  }
  static CuaError SecureField() { return new CuaError("secure_field", "The focused field is a password field. Ask the person to type it themselves."); }

  // Runs one UI Automation pattern call with a deadline. A call still running at the deadline is left to
  // finish (a modal dialog it opened keeps it busy) and reported as pending; it is never repeated.
  static bool CallPattern(ThreadStart call) {
    Exception failure = null;
    Thread worker = new Thread(delegate() { try { call(); } catch (Exception error) { failure = error; } });
    worker.IsBackground = true;
    worker.Start();
    if (!worker.Join(PatternWaitMs)) return false;
    if (failure is ElementNotEnabledException) throw new CuaError("element_disabled", "That element is disabled.");
    if (failure is ElementNotAvailableException) throw new CuaError("action_failed", "The element went away while it was being acted on.");
    if (failure != null) throw new CuaError("action_failed", "The application did not complete that action.");
    return true;
  }

  // A plain left click on a ref through UI Automation, ZCode's ladder: Invoke, Toggle, SelectionItem, then
  // ExpandCollapse (a menu item with a submenu is expanded rather than invoked: some menus ignore Invoke; an
  // open element collapses, as a click would). Null when the element offers none of these, so the caller
  // can fall back to real input.
  static Hashtable ClickByPattern(IntPtr hwnd, AutomationElement target) {
    object pattern;
    ThreadStart call = null;
    ExpandCollapsePattern expander = target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern) && ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState != ExpandCollapseState.LeafNode ? (ExpandCollapsePattern)pattern : null;
    ThreadStart expand = null;
    if (expander != null) { bool open = expander.Current.ExpandCollapseState == ExpandCollapseState.Expanded; expand = delegate() { if (open) expander.Collapse(); else expander.Expand(); }; }
    if (target.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
      InvokePattern invoke = (InvokePattern)pattern;
      call = expand != null && RoleOf(target.Current) == "MenuItem" ? expand : delegate() { invoke.Invoke(); };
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
    bool finished = CallPattern(call);
    Thread.Sleep(finished ? 150 : 50);
    Hashtable result = Done(hwnd, target, "ui_automation");
    if (!finished) result["pending"] = true;
    return result;
  }

  // set_value: a text field's whole value, or a slider's or spinner's number; read back to confirm.
  static Hashtable SetValue(IntPtr hwnd, AutomationElement target, string text) {
    if (target.Current.IsPassword) throw SecureField();
    object pattern;
    if (target.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
      ValuePattern value = (ValuePattern)pattern;
      if (value.Current.IsReadOnly) throw new CuaError("value_readonly", "That field is read-only.");
      try { target.SetFocus(); } catch (Exception) { }
      value.SetValue(text ?? "");
      Thread.Sleep(150);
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
      Thread.Sleep(150);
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
      Thread.Sleep(150);
      return Done(hwnd, target, "ui_automation");
    }
    // The ref may be the item itself rather than its list.
    if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      string own = (target.Current.Name ?? "").Trim();
      if (own.Length > 0 && own.IndexOf(option.Trim(), StringComparison.OrdinalIgnoreCase) >= 0) {
        object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
        ((SelectionItemPattern)pattern).Select();
        Thread.Sleep(150);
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
    Thread.Sleep(150);
    return Done(hwnd, target, "ui_automation");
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
    if (GetForegroundWindow() != hwnd) {
      // An ALT tap lifts the foreground lock so SetForegroundWindow is honoured for a background process.
      List<INPUT> alt = new List<INPUT>(); alt.Add(Key(0x12, 0, 0)); alt.Add(Key(0x12, 0, 2)); Send(alt);
      SetForegroundWindow(hwnd);
      for (int i = 0; i < 20 && GetForegroundWindow() != hwnd; i++) Thread.Sleep(15);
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

  public static Hashtable Input(CuaAction a) {
    Hashtable window; IntPtr hwnd = Resolve(a.WindowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    string app = (string)window["app"] ?? "", type = a.Type ?? "";
    bool pointer = type == "click" || type == "double_click" || type == "scroll" || type == "drag";
    if (Browsers.Contains(app)) throw new CuaError("app_restricted", "Browser windows are read-only for OS Computer Use. Use the browser tools for web pages.");
    if ((Terminals.Contains(app) || TerminalClasses.Contains(ClassOf(hwnd))) && !pointer) throw new CuaError("app_restricted", "Terminal windows accept clicks and scrolling only. Use the shell tool to run commands.");
    // Points taken from a screenshot are stale once the window has moved or changed size.
    if (a.HasExpect && ((int)bounds["x"] != a.ExpectX || (int)bounds["y"] != a.ExpectY || (int)bounds["w"] != a.ExpectW || (int)bounds["h"] != a.ExpectH))
      throw new CuaError("frame_stale", "The window has moved or changed size since that screenshot. Take a new os_screenshot (or use a ref from os_snapshot) and try again.");
    Hashtable dialog = ModalDialog(hwnd);
    if (dialog != null) throw DialogOpen(dialog);
    AutomationElement target = String.IsNullOrEmpty(a.Rid) ? null : FindElement(hwnd, a.Rid);
    if (type == "set_value" || type == "select") {
      if (target == null) throw new CuaError("invalid_request", "A ref from os_snapshot is required for " + type + ".");
      return type == "set_value" ? SetValue(hwnd, target, a.Text) : SelectOption(hwnd, target, a.Option);
    }
    List<ushort> held = Held(a.Modifiers);
    bool plainClick = type == "click" && (String.IsNullOrEmpty(a.Button) || a.Button == "left") && a.Count <= 1 && held.Count == 0;
    // A ref click goes through UI Automation first: no foreground needed, and a covered element still works.
    // Chromium-based windows accept such calls without acting on them, so they get real input.
    bool chromium = ClassOf(hwnd).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal);
    if (target != null && plainClick && a.Strategy != "event" && !chromium) {
      Hashtable done = ClickByPattern(hwnd, target);
      if (done != null) return done;
    }
    // ctrl+click on a list item adds it to (or takes it out of) the selection through UI Automation: list item
    // rectangles are not reliable enough for a pixel click once a list has scrolled.
    object multi;
    if (target != null && type == "click" && a.Strategy != "event" && !chromium && held.Count == 1 && held[0] == 0x11 && (String.IsNullOrEmpty(a.Button) || a.Button == "left") && a.Count <= 1
      && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out multi)) return SelectItem(hwnd, target, (SelectionItemPattern)multi, held);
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
      from = ScreenPoint(hwnd, bounds, target, a.X, a.Y);
    }
    if (target != null && type == "text" && target.Current.IsPassword) throw SecureField();
    Focus(hwnd);
    if (pointer) {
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
    else {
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
    Thread.Sleep(250);
    return Done(hwnd, target, "input");
  }

  // A list item chosen through UI Automation; with ctrl it joins the selection instead of replacing it.
  static Hashtable SelectItem(IntPtr hwnd, AutomationElement target, SelectionItemPattern item, List<ushort> held) {
    object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
    if (held.Contains(0x11)) { if (item.Current.IsSelected) item.RemoveFromSelection(); else item.AddToSelection(); }
    else item.Select();
    Thread.Sleep(200);
    return Done(hwnd, target, "ui_automation");
  }

  static void PressKey(IntPtr hwnd, CuaAction a, List<ushort> held) {
    ushort vk; bool shift = false;
    string key = a.Key ?? "";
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
    Press(held, true);
    try {
      List<INPUT> down = new List<INPUT>(); down.Add(MoveTo(from.X, from.Y)); down.Add(Mouse(0x0002, 0)); Send(down);
      Thread.Sleep(35);
      const int steps = 12;
      for (int i = 1; i <= steps; i++) {
        List<INPUT> move = new List<INPUT>(); move.Add(MoveTo(from.X + (to.X - from.X) * i / steps, from.Y + (to.Y - from.Y) * i / steps)); Send(move);
        Thread.Sleep(25);
      }
      List<INPUT> up = new List<INPUT>(); up.Add(Mouse(0x0004, 0)); Send(up);
    } finally { Press(held, false); }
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
