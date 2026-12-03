# Windows worker for OS Computer Use. One request on stdin (JSON), one reply on stdout (JSON), then exit; or, with
# -Serve, one JSON request per stdin line answered by one JSON line, until stdin closes.
# Commands: windows | screenshot | snapshot | input. It never runs anything from the request: the request only
# names a window and one bounded action. Windows PowerShell 5.1 compatible; the C# below targets C# 5.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

$source = @'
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
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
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

  const int MaxWindows = 64, MaxNodes = 150, MaxDepth = 12, MaxVisit = 3000, MaxPngBase64 = 1500000, MaxValue = 120, TextChunk = 32;

  // Owner policy (2026-12-01): terminals take pointer input only (typing there would bypass the shell tool's
  // gate); browsers take no input (the browser tools own web pages). A terminal is a console-class window or a
  // terminal emulator's process; a GUI that a script host (powershell.exe) shows is not a terminal.
  static readonly HashSet<string> TerminalClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow", "VirtualConsoleClass", "mintty", "PuTTY" };
  static readonly HashSet<string> Terminals = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "WindowsTerminal", "wt", "OpenConsole", "powershell_ise", "mintty", "alacritty", "wezterm-gui", "ConEmu", "ConEmu64", "Tabby", "Hyper",
    "kitty", "putty", "MobaXterm", "Termius", "WindTerm", "FinalShell", "Xshell" };
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
  static string ClassOf(IntPtr hwnd) { StringBuilder name = new StringBuilder(256); GetClassName(hwnd, name, name.Capacity); return name.ToString(); }
  static readonly HashSet<string> Browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "msedge", "chrome", "firefox", "brave", "opera", "vivaldi", "iexplore", "chromium", "arc", "librewolf", "waterfox", "browser", "360se",
    "360chrome", "qqbrowser", "sogouexplorer", "2345explorer", "maxthon", "liebao" };
  // Control types a person acts on; the interactive filter keeps these and named text for context.
  static readonly HashSet<string> Actionable = new HashSet<string> {
    "Button", "CheckBox", "ComboBox", "Edit", "Hyperlink", "ListItem", "MenuItem", "RadioButton", "Slider", "Spinner", "TabItem",
    "TreeItem", "Document", "SplitButton", "DataItem", "List", "Tree", "Tab", "Menu" };
  static readonly HashSet<string> Context = new HashSet<string> { "Text", "Header", "HeaderItem", "StatusBar", "Window" };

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

  static Hashtable Describe(IntPtr hwnd, IntPtr foreground) {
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

  // State a text-only model needs to check its own work: field values (never a password field's), toggle and selection.
  static void AddState(AutomationElement element, AutomationElement.AutomationElementInformation info, string role, Hashtable node) {
    object pattern;
    if (role == "Edit" || role == "ComboBox" || role == "Spinner" || role == "Document") {
      if (info.IsPassword) node["password"] = true;
      else if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) { string value = Clip(((ValuePattern)pattern).Current.Value, MaxValue); if (value.Length > 0) node["value"] = value; }
    }
    if ((role == "CheckBox" || role == "Button" || role == "MenuItem") && element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) {
      ToggleState state = ((TogglePattern)pattern).Current.ToggleState;
      node["toggle"] = state == ToggleState.On ? "on" : state == ToggleState.Off ? "off" : "mixed";
    }
    if ((role == "ListItem" || role == "RadioButton" || role == "TabItem" || role == "TreeItem" || role == "DataItem") && element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
      node["selected"] = ((SelectionItemPattern)pattern).Current.IsSelected;
  }

  static string RuntimeIdOf(AutomationElement element) {
    int[] id = element.GetRuntimeId();
    string[] parts = new string[id.Length];
    for (int i = 0; i < id.Length; i++) parts[i] = id[i].ToString();
    return String.Join(".", parts);
  }

  // `filter` "interactive" keeps actionable controls and named text; structure in between is skipped and
  // its children rise to the nearest kept ancestor. Every node carries a ref (w<n>) and its UIA runtime id.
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
        bool emit = !interactive || depth == 0 || Actionable.Contains(role) || (named && Context.Contains(role));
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
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    IntPtr front = GetForegroundWindow();
    after["targetInFront"] = front == hwnd;
    int length = GetWindowTextLength(front);
    if (front != hwnd && length > 0) { StringBuilder title = new StringBuilder(length + 1); GetWindowText(front, title, title.Capacity); after["frontWindow"] = Clip(title.ToString(), 200); }
    try { AutomationElement focused = AutomationElement.FocusedElement; if (focused != null) after["focused"] = Brief(focused, (int)pid); } catch (Exception) { }
    if (target != null) { try { after["target"] = Brief(target, (int)pid); } catch (ElementNotAvailableException) { after["targetGone"] = true; } }
    return after;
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
      // The hit is the target or lies inside it.
      AutomationElement up = hit;
      for (int depth = 0; up != null && depth < 6; depth++) { if (Automation.Compare(up, target)) return true; up = walker.GetParent(up); }
      // The hit is a near container of the target (a list or combo box), never the window or a plain pane.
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

  static Hashtable SetValue(IntPtr hwnd, AutomationElement target, string text) {
    if (target.Current.IsPassword) throw SecureField();
    object pattern;
    if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) throw new CuaError("value_unsupported", "That element has no settable value. Click it and use a text action instead.");
    ValuePattern value = (ValuePattern)pattern;
    if (value.Current.IsReadOnly) throw new CuaError("value_readonly", "That field is read-only.");
    try { target.SetFocus(); } catch (Exception) { }
    value.SetValue(text ?? "");
    Thread.Sleep(150);
    return Observe(hwnd, target);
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
      return Observe(hwnd, target);
    }
    // The ref may be the item itself rather than its list.
    if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      string own = (target.Current.Name ?? "").Trim();
      if (own.Length > 0 && own.IndexOf(option.Trim(), StringComparison.OrdinalIgnoreCase) >= 0) {
        object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
        ((SelectionItemPattern)pattern).Select();
        Thread.Sleep(150);
        return Observe(hwnd, target);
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
    return Observe(hwnd, target);
  }

  static INPUT Mouse(uint flags, int data) { INPUT input = new INPUT(); input.type = 0; input.u.mi.dwFlags = flags; input.u.mi.mouseData = unchecked((uint)data); return input; }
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
    if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window could not be focused. Check for a modal dialog or choose another visible window.");
  }

  static readonly Dictionary<string, ushort> Named = new Dictionary<string, ushort> {
    { "enter", 0x0D }, { "tab", 0x09 }, { "esc", 0x1B }, { "escape", 0x1B }, { "backspace", 0x08 }, { "delete", 0x2E }, { "up", 0x26 }, { "down", 0x28 },
    { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "space", 0x20 }, { "insert", 0x2D },
    { "f1", 0x70 }, { "f2", 0x71 }, { "f3", 0x72 }, { "f4", 0x73 }, { "f5", 0x74 }, { "f6", 0x75 }, { "f7", 0x76 }, { "f8", 0x77 }, { "f9", 0x78 }, { "f10", 0x79 }, { "f11", 0x7A }, { "f12", 0x7B } };
  static readonly Dictionary<string, ushort> Modifiers = new Dictionary<string, ushort> { { "ctrl", 0x11 }, { "alt", 0x12 }, { "shift", 0x10 }, { "cmd", 0x5B } };

  public static Hashtable Input(string type, string windowId, int x, int y, string button, int deltaY, string key, string[] modifiers, string text, string rid, string option) {
    Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    string app = (string)window["app"] ?? "";
    bool pointer = type == "click" || type == "double_click" || type == "scroll";
    if (Browsers.Contains(app)) throw new CuaError("app_restricted", "Browser windows are read-only for OS Computer Use. Use the browser tools for web pages.");
    if ((Terminals.Contains(app) || TerminalClasses.Contains(ClassOf(hwnd))) && !pointer) throw new CuaError("app_restricted", "Terminal windows accept clicks and scrolling only. Use the shell tool to run commands.");
    AutomationElement target = String.IsNullOrEmpty(rid) ? null : FindElement(hwnd, rid);
    if (type == "set_value" || type == "select") {
      if (target == null) throw new CuaError("invalid_request", "A ref from os_snapshot is required for " + type + ".");
      return type == "set_value" ? SetValue(hwnd, target, text) : SelectOption(hwnd, target, option);
    }
    if (target != null && pointer) {
      AutomationElement.AutomationElementInformation info = target.Current;
      System.Windows.Rect box = info.BoundingRectangle;
      // A list or tree item scrolled out of view is chosen through UI Automation (scrolled into view and
      // selected), not by a pixel click: right after scrolling, item rectangles do not reliably match what is drawn.
      object selectable;
      if ((box.IsEmpty || info.IsOffscreen) && type == "click" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out selectable)) {
        Focus(hwnd);
        object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
        ((SelectionItemPattern)selectable).Select();
        Thread.Sleep(200);
        return Observe(hwnd, target);
      }
      if (box.IsEmpty || info.IsOffscreen) throw new CuaError("element_offscreen", "That element is not on screen. Scroll it into view and run os_snapshot again.");
      x = (int)(box.X + box.Width / 2) - (int)bounds["x"]; y = (int)(box.Y + box.Height / 2) - (int)bounds["y"];
    }
    if (target != null && type == "text" && target.Current.IsPassword) throw SecureField();
    Focus(hwnd);
    // With the window in front, the point must land on the ref's element (or a part of it), never on a
    // neighbour that moved into its place or on something covering it.
    if (target != null && pointer && !HitsElement(new System.Windows.Point((int)bounds["x"] + x, (int)bounds["y"] + y), target)) {
      // A list item whose drawn position disagrees with UI Automation is chosen through UI Automation instead.
      object item;
      if (type == "click" && target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out item)) {
        object scroll; if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll)) { try { ((ScrollItemPattern)scroll).ScrollIntoView(); } catch (Exception) { } }
        ((SelectionItemPattern)item).Select();
        Thread.Sleep(200);
        return Observe(hwnd, target);
      }
      throw new CuaError("target_moved", "Another element is at that element's position (it may be covered or still moving). Run os_snapshot again.");
    }
    // A key with a ref goes to that element: give it keyboard focus first.
    if (target != null && type == "key") { try { target.SetFocus(); Thread.Sleep(80); } catch (Exception) { throw new CuaError("element_unfocusable", "That element cannot take keyboard focus. Click it, then press the key without a ref."); } }
    // Text with a ref goes into that field: give it keyboard focus first.
    if (target != null && type == "text") { try { target.SetFocus(); Thread.Sleep(80); } catch (Exception) { throw new CuaError("element_unfocusable", "That element cannot take keyboard focus. Click it, then send text without a ref."); } }
    List<INPUT> inputs = new List<INPUT>();
    if (pointer) {
      if (x < 0 || y < 0 || x >= (int)bounds["w"] || y >= (int)bounds["h"]) throw new CuaError("point_outside_window", "The pointer coordinates are outside the target window.");
      POINT point = new POINT(); point.X = (int)bounds["x"] + x; point.Y = (int)bounds["y"] + y;
      IntPtr under = GetAncestor(WindowFromPoint(point), 2);
      if (under != hwnd) throw new CuaError("point_covered", "The point is covered or belongs to another window. Inspect the target again.");
      if (!SetCursorPos(point.X, point.Y)) throw new CuaError("point_offscreen", "That point is outside the active displays.");
      Thread.Sleep(30);
      if (type == "scroll") {
        // Positive deltaY scrolls down; one wheel notch (120) is about 100 points.
        inputs.Add(Mouse(0x0800, (int)Math.Round(-deltaY * 1.2)));
      } else {
        uint down = button == "right" ? 0x0008u : button == "middle" ? 0x0020u : 0x0002u, up = down << 1;
        int presses = type == "double_click" ? 2 : 1;
        for (int i = 0; i < presses; i++) { inputs.Add(Mouse(down, 0)); inputs.Add(Mouse(up, 0)); }
      }
    } else if (type == "key") {
      ushort vk; bool shift = false;
      if (!Named.TryGetValue(key ?? "", out vk)) {
        if (key == null || key.Length != 1) throw new CuaError("invalid_request", "Use a named or single key for key input. Use text for Unicode characters.");
        // A character key into a password field is typing a credential.
        if ((modifiers == null || modifiers.Length == 0 || Array.TrueForAll(modifiers, m => m == "shift")) && FocusIsPassword()) throw SecureField();
        short scan = VkKeyScan(key[0]);
        if (scan == -1) throw new CuaError("invalid_request", "That key is not on the current keyboard layout. Use text for Unicode characters.");
        vk = (ushort)(scan & 0xFF); shift = (scan & 0x100) != 0;
      }
      List<ushort> held = new List<ushort>();
      if (modifiers != null) foreach (string name in modifiers) { ushort code; if (Modifiers.TryGetValue(name, out code) && !held.Contains(code)) held.Add(code); }
      if (shift && !held.Contains(0x10)) held.Add(0x10);
      foreach (ushort code in held) inputs.Add(Key(code, 0, 0));
      inputs.Add(Key(vk, 0, 0)); inputs.Add(Key(vk, 0, 2));
      for (int i = held.Count - 1; i >= 0; i--) inputs.Add(Key(held[i], 0, 2));
    } else if (type == "text") {
      if (FocusIsPassword()) throw SecureField();
      if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus before input. Observe the desktop again.");
      // KEYEVENTF_UNICODE delivers each UTF-16 unit without depending on the keyboard layout. Small chunks with a
      // short pause keep slower applications from dropping characters; a surrogate pair is never split.
      string value = text ?? "";
      for (int start = 0; start < value.Length; ) {
        int end = Math.Min(start + TextChunk, value.Length);
        if (end < value.Length && Char.IsHighSurrogate(value[end - 1])) end++;
        List<INPUT> chunk = new List<INPUT>();
        for (int i = start; i < end; i++) { chunk.Add(Key(0, value[i], 4)); chunk.Add(Key(0, value[i], 4 | 2)); }
        if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus while typing; part of the text may have been typed. Observe the window again.");
        Send(chunk);
        start = end;
        if (start < value.Length) Thread.Sleep(10);
      }
      Thread.Sleep(250);
      return Observe(hwnd, target);
    } else throw new CuaError("invalid_request", "Invalid Windows input action.");
    if (GetForegroundWindow() != hwnd) throw new CuaError("window_not_focused", "The target window lost focus before input. Observe the desktop again.");
    Send(inputs);
    Thread.Sleep(250);
    return Observe(hwnd, target);
  }
}
'@

# One request in, one reply out. The reply is a single JSON line (ConvertTo-Json -Compress escapes newlines).
function Get-Reply([string]$raw) {
  try {
    $raw = $raw.TrimStart([char]0xFEFF)
    if ($raw.Length -gt 65536) { throw (New-Object System.InvalidOperationException 'request too large') }
    $request = $raw | ConvertFrom-Json
    switch ($request.command) {
      'windows' { return (ConvertTo-Json -InputObject @{ ok = $true; value = @([Cua]::Windows()) } -Depth 8 -Compress) }
      'screenshot' { $value = [Cua]::Screenshot([string]$request.windowId) }
      'snapshot' { $value = [Cua]::Snapshot([string]$request.windowId, [string]$request.filter) }
      'input' {
        $action = $request.action
        if ($null -eq $action) { throw (New-Object CuaError 'invalid_request', 'An input action is required.') }
        $modifiers = @(); if ($null -ne $action.modifiers) { $modifiers = @($action.modifiers | ForEach-Object { [string]$_ }) }
        $x = 0; $y = 0; $delta = 0
        if ($null -ne $action.x) { $x = [int]$action.x }; if ($null -ne $action.y) { $y = [int]$action.y }; if ($null -ne $action.deltaY) { $delta = [int]$action.deltaY }
        $after = [Cua]::Input([string]$action.type, [string]$action.windowId, $x, $y, [string]$action.button, $delta, [string]$action.key, [string[]]$modifiers, [string]$action.text, [string]$action.rid, [string]$action.option)
        $value = @{ applied = $true; after = $after }
      }
      default { throw (New-Object CuaError 'invalid_request', 'Unknown Windows computer-use command.') }
    }
    return (@{ ok = $true; value = $value } | ConvertTo-Json -Depth 8 -Compress)
  } catch {
    $inner = $_.Exception
    while ($null -ne $inner -and -not ($inner.GetType().Name -eq 'CuaError') -and $null -ne $inner.InnerException) { $inner = $inner.InnerException }
    if ($null -ne $inner -and $inner.GetType().Name -eq 'CuaError') { $reply = @{ ok = $false; code = $inner.Code; message = $inner.Message } }
    elseif ($env:XUENESS_OS_CUA_DEBUG -eq '1') { $reply = @{ ok = $false; code = 'os_cua_execution_failed'; message = [string]$_.Exception } }
    else { $reply = @{ ok = $false; code = 'os_cua_execution_failed'; message = 'Windows did not complete the requested desktop action.' } }
    return ($reply | ConvertTo-Json -Depth 8 -Compress)
  }
}

try {
  Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase
  [Cua]::Init()
} catch {
  [Console]::Out.Write((@{ ok = $false; code = 'os_cua_execution_failed'; message = 'The Windows helper could not prepare its interop layer.' } | ConvertTo-Json -Compress))
  exit 1
}
if ($args -contains '-Serve') {
  # Long-lived mode: the interop layer is compiled once; each stdin line is one request, answered by one line.
  # The plugin keeps one such process per session of the plugin and ends it on cancel, timeout or disable.
  [Console]::Out.WriteLine('{"ready":true}'); [Console]::Out.Flush()
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if (-not $line.Trim()) { continue }
    [Console]::Out.WriteLine((Get-Reply $line)); [Console]::Out.Flush()
  }
} else {
  [Console]::Out.Write((Get-Reply ([Console]::In.ReadToEnd())))
}