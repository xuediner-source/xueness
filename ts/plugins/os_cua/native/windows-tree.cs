
// Reading a window: the second part of `Cua` (windows-cua.cs). windows-worker.ps1 appends this file to that one, so it
// has no `using` lines of its own. C# 5.
//
// Windows is asked once for the whole tree of what can be seen, with every property in the same answer. Asking element by
// element took a call between two programs for each name, place and state; it stopped twelve levels deep, which is before the
// first button of any Electron program, and one element without a control type ended it (File Explorer has some).
// Menus and drop-down lists are windows of their own in Windows; they are read along with the window they belong to, as
// Codex's Computer Use does with "related transient UI".
public static partial class Cua {
  const int MostNodes = 250, MostShownDepth = 20, MostFound = 40, MostPopups = 4, MostHeld = 3000;
  /// How much of a text is given: of any field, of the one that is being written in, and of one that was asked for.
  const int FieldText = 120, FocusText = 600, AskedText = 8000;

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref uint size);

  /// The program behind a window, by the name of its file.
  static string AppOf(uint pid) {
    IntPtr process = OpenProcess(0x1000u, false, pid);
    if (process != IntPtr.Zero) {
      try { StringBuilder name = new StringBuilder(1024); uint size = 1024; if (QueryFullProcessImageNameW(process, 0, name, ref size)) return Path.GetFileNameWithoutExtension(name.ToString()); }
      catch (Exception) { }
      finally { CloseHandle(process); }
    }
    try { using (Process proc = Process.GetProcessById((int)pid)) return proc.ProcessName; } catch (Exception) { return ""; }
  }

  // ---- Windows that belong to a window: menus, drop-down lists, pop-ups ----
  static readonly HashSet<string> NoPopup = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "tooltips_class32", "SysShadow", "IME", "MSCTFIME UI", "WorkerW", "Progman", "Shell_TrayWnd", "Ghost" };
  static List<IntPtr> Popups(IntPtr hwnd) {
    List<IntPtr> found = new List<IntPtr>();
    uint pid, thread = GetWindowThreadProcessId(hwnd, out pid);
    EnumWindows(delegate(IntPtr other, IntPtr unused) {
      if (other == hwnd || !IsWindowVisible(other) || IsIconic(other)) return true;
      uint otherPid, otherThread = GetWindowThreadProcessId(other, out otherPid);
      if (otherPid != pid) return true;
      int cloaked; if (DwmGetWindowAttribute(other, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      string kind = ClassOf(other);
      if (NoPopup.Contains(kind)) return true;
      bool owned = GetWindow(other, 4) == hwnd || GetAncestor(other, 3) == hwnd;
      bool menu = kind == "#32768" || kind == "ComboLBox" || kind.StartsWith("Xaml_WindowedPopup", StringComparison.Ordinal) || kind.StartsWith("Microsoft.UI.Content.PopupWindow", StringComparison.Ordinal);
      // A window with a title is listed by itself (a dialog, a tool window the person can name).
      if (menu ? !(owned || otherThread == thread) : !owned || GetWindowTextLength(other) > 0 && (ExStyle(other) & 0x80) == 0) return true;
      RECT box;
      if (!Bounds(other, out box) || box.Right - box.Left < 12 || box.Bottom - box.Top < 8) return true;
      found.Add(other);
      return found.Count < MostPopups;
    }, IntPtr.Zero);
    return found;
  }
  static bool Belongs(IntPtr top, IntPtr hwnd) { return top == hwnd || Popups(hwnd).Contains(top); }

  // ---- The tree ----
  static CacheRequest seenTree, wholeTree;
  static CacheRequest TreeRequest(bool seenOnly) {
    CacheRequest made = seenOnly ? seenTree : wholeTree;
    if (made != null) return made;
    made = new CacheRequest();
    made.AutomationElementMode = AutomationElementMode.Full;
    made.TreeScope = TreeScope.Element | TreeScope.Descendants;
    // What is scrolled or folded away is left out by Windows itself; the children of something left out move up to its parent.
    made.TreeFilter = seenOnly ? (Condition)new AndCondition(Automation.ControlViewCondition, new PropertyCondition(AutomationElement.IsOffscreenProperty, false)) : Automation.ControlViewCondition;
    foreach (AutomationProperty property in new AutomationProperty[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty,
      AutomationElement.IsOffscreenProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsKeyboardFocusableProperty, AutomationElement.IsPasswordProperty, AutomationElement.RuntimeIdProperty,
      AutomationElement.NativeWindowHandleProperty, AutomationElement.HelpTextProperty, AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
      AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsRangeValuePatternAvailableProperty,
      AutomationElement.IsScrollItemPatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty, ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty,
      SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, RangeValuePattern.ValueProperty, RangeValuePattern.MinimumProperty, RangeValuePattern.MaximumProperty, RangeValuePattern.IsReadOnlyProperty,
      ScrollPattern.VerticallyScrollableProperty, ScrollPattern.VerticalScrollPercentProperty }) made.Add(property);
    if (seenOnly) seenTree = made; else wholeTree = made;
    return made;
  }
  static AutomationElement ReadTree(AutomationElement from, bool seenOnly) { return from.GetUpdatedCache(TreeRequest(seenOnly)); }

  static object Kept(AutomationElement element, AutomationProperty property) {
    object value = element.GetCachedPropertyValue(property, true);
    return value == AutomationElement.NotSupported ? null : value;
  }
  static string KeptId(AutomationElement element) {
    int[] id = element.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty, true) as int[];
    if (id == null || id.Length == 0) return RuntimeIdOf(element);
    string[] parts = new string[id.Length];
    for (int i = 0; i < id.Length; i++) parts[i] = id[i].ToString();
    return String.Join(".", parts);
  }
  static bool Offers(AutomationElement element, AutomationProperty property) { object value = Kept(element, property); return value is bool && (bool)value; }

  // ---- Elements that were shown stay at hand, so that acting on one does not search the whole window for it again ----
  static Dictionary<string, AutomationElement> heldNow = new Dictionary<string, AutomationElement>(), heldBefore = new Dictionary<string, AutomationElement>();
  static void Hold(string rid, AutomationElement element) {
    if (heldNow.Count >= MostHeld) { heldBefore = heldNow; heldNow = new Dictionary<string, AutomationElement>(); }
    heldNow[rid] = element;
  }
  static AutomationElement HeldElement(string rid) {
    AutomationElement element;
    if (!heldNow.TryGetValue(rid, out element) && !heldBefore.TryGetValue(rid, out element)) return null;
    // Gone, or something else by now: the search says so.
    try { return RuntimeIdOf(element) == rid && element.Current.ProcessId != 0 && element.Current.ControlType != null ? element : null; } catch (Exception) { return null; }
  }

  sealed class Seen {
    public AutomationElement Element; public string Role, Name; public int Depth; public bool Word, Popup, Path;
  }
  sealed class Reading {
    public bool Interactive; public string Query; public List<Seen> All = new List<Seen>(); public int Visited, Matches; public bool Cut;
  }
  static string NameOf(AutomationElement element) {
    string name = (element.Cached.Name ?? "").Trim();
    return name.Length > 0 ? name : (element.Cached.HelpText ?? "").Trim();
  }
  static bool Matches(AutomationElement element, string role, string name, string query) {
    if (name.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 || String.Equals(role, query, StringComparison.OrdinalIgnoreCase)) return true;
    return !Secret(element.Cached) && (Kept(element, ValuePattern.ValueProperty) as string ?? "").IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0;
  }

  static void Walk(Reading reading, AutomationElement element, int depth, string around, List<Seen> path, bool popup) {
    if (++reading.Visited > 20000) { reading.Cut = true; return; }
    string role = RoleOf(element.Cached), name = NameOf(element);
    // How far a list is scrolled stands beside the list itself.
    if (role == "ScrollBar") return;
    bool named = name.Length > 0, top = path.Count == 0 && depth == 0, scrolls = Offers(element, ScrollPattern.VerticallyScrollableProperty);
    bool word = role == "Text" || role == "Image";
    bool emit = top || (reading.Interactive ? Actionable.Contains(role) || named && Context.Contains(role) : named || scrolls || !Layout.Contains(role));
    // The words of a control are its name already; words and pictures without any say nothing.
    if (!top && word && (!named || name == around)) emit = false;
    // So are the cells that only repeat the name of their row.
    if (!top && role == "Edit" && around.Length > 0 && !element.Cached.IsKeyboardFocusable && (Kept(element, ValuePattern.ValueProperty) as string ?? "").Trim() == around) emit = false;
    Seen mine = new Seen(); mine.Element = element; mine.Role = role; mine.Name = name; mine.Depth = depth; mine.Word = word; mine.Popup = top && popup;
    bool hit = reading.Query == null || Matches(element, role, name, reading.Query);
    if (reading.Query != null) {
      if (emit && hit && !top) {
        reading.Matches++;
        foreach (Seen step in path) if (!step.Path) { step.Path = true; reading.All.Add(step); }
        if (!mine.Path) { mine.Path = true; reading.All.Add(mine); }
      }
      if (reading.Matches > MostFound) { reading.Cut = true; return; }
    } else if (emit) reading.All.Add(mine);
    if (emit) path.Add(mine);
    foreach (AutomationElement child in element.CachedChildren) Walk(reading, child, emit ? Math.Min(depth + 1, MostShownDepth) : depth, named ? name : around, path, popup);
    if (emit) path.RemoveAt(path.Count - 1);
  }

  static void AddKeptState(AutomationElement element, string role, Hashtable node, int limit, ref int asked) {
    object value;
    if (role == "Edit" || role == "ComboBox" || role == "Spinner" || role == "Document") {
      if (Secret(element.Cached)) node["password"] = true;
      else {
        string text = Kept(element, ValuePattern.ValueProperty) as string;
        // Newer editors give their text only when asked for it, one call each.
        if (String.IsNullOrEmpty(text) && (role == "Edit" || role == "Document") && Offers(element, AutomationElement.IsTextPatternAvailableProperty) && asked++ < 4) {
          try { object pattern; if (element.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) text = ((TextPattern)pattern).DocumentRange.GetText(limit + 1); } catch (Exception) { }
        }
        if (!String.IsNullOrEmpty(text)) {
          if (limit > FieldText) { text = text.Replace("\r\n", "\n").Replace('\r', '\n'); node["value"] = text.Length > limit ? text.Substring(0, limit) + " [cut]" : text; }
          else node["value"] = Clip(text, limit);
        }
      }
    }
    if (!node.ContainsKey("value") && !node.ContainsKey("password") && (role == "Slider" || role == "Spinner" || role == "ProgressBar" || role == "ScrollBar") && (value = Kept(element, RangeValuePattern.ValueProperty)) is double) {
      object least = Kept(element, RangeValuePattern.MinimumProperty), most = Kept(element, RangeValuePattern.MaximumProperty);
      node["value"] = Number((double)value) + (least is double && most is double ? " (range " + Number((double)least) + " to " + Number((double)most) + ")" : "");
    }
    if ((role == "CheckBox" || role == "Button" || role == "MenuItem") && (value = Kept(element, TogglePattern.ToggleStateProperty)) is ToggleState) node["toggle"] = (ToggleState)value == ToggleState.On ? "on" : (ToggleState)value == ToggleState.Off ? "off" : "mixed";
    if ((role == "ListItem" || role == "RadioButton" || role == "TabItem" || role == "TreeItem" || role == "DataItem") && (value = Kept(element, SelectionItemPattern.IsSelectedProperty)) is bool) node["selected"] = (bool)value;
    if ((role == "ComboBox" || role == "TreeItem" || role == "MenuItem" || role == "SplitButton" || role == "Button") && (value = Kept(element, ExpandCollapsePattern.ExpandCollapseStateProperty)) is ExpandCollapseState && (ExpandCollapseState)value != ExpandCollapseState.LeafNode)
      node["expanded"] = (ExpandCollapseState)value != ExpandCollapseState.Collapsed;
    if (Offers(element, ScrollPattern.VerticallyScrollableProperty) && (value = Kept(element, ScrollPattern.VerticalScrollPercentProperty)) is double && (double)value >= 0) node["scroll"] = (int)Math.Round((double)value);
  }
  static string[] KeptActions(AutomationElement element, string role) {
    List<string> actions = new List<string>(); object value;
    if (Offers(element, AutomationElement.IsInvokePatternAvailableProperty)) actions.Add("invoke");
    if (Offers(element, AutomationElement.IsTogglePatternAvailableProperty)) actions.Add("toggle");
    if (Offers(element, AutomationElement.IsSelectionItemPatternAvailableProperty)) { actions.Add("select"); actions.Add("add_to_selection"); actions.Add("remove_from_selection"); }
    if ((value = Kept(element, ExpandCollapsePattern.ExpandCollapseStateProperty)) is ExpandCollapseState && (ExpandCollapseState)value != ExpandCollapseState.LeafNode) { actions.Add("expand"); actions.Add("collapse"); }
    if (Offers(element, AutomationElement.IsValuePatternAvailableProperty) && !Secret(element.Cached) && !Offers(element, ValuePattern.IsReadOnlyProperty)) actions.Add("set_value");
    if (Offers(element, AutomationElement.IsRangeValuePatternAvailableProperty) && !Offers(element, RangeValuePattern.IsReadOnlyProperty)) actions.Add("range_value");
    if (Offers(element, AutomationElement.IsScrollItemPatternAvailableProperty)) actions.Add("scroll_into_view");
    if (element.Cached.IsKeyboardFocusable && role != "Window") actions.Add("focus");
    return actions.ToArray();
  }

  static string FocusedRid(IntPtr hwnd) {
    uint pid, thread = GetWindowThreadProcessId(hwnd, out pid);
    try { AutomationElement focused = AutomationElement.FocusedElement; if (focused != null && focused.Current.ProcessId == (int)pid) return RuntimeIdOf(focused); } catch (Exception) { }
    try {
      GUITHREADINFO info = new GUITHREADINFO(); info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
      if (GetGUIThreadInfo(thread, ref info) && info.hwndFocus != IntPtr.Zero) { AutomationElement focused = AutomationElement.FromHandle(info.hwndFocus); if (focused != null) return RuntimeIdOf(focused); }
    } catch (Exception) { }
    return null;
  }

  public static Hashtable Snapshot(string windowId, string filter, bool boxes) { return Look(windowId, filter, boxes, null, null); }

  /// What can be seen of a window, as the plugin gives it to the model. `query`: only what has these words, also out of view.
  /// `rid`: one element with everything in it, and its text in full.
  /// Every node carries its UIA runtime id, from which the plugin gives it a ref that stays the same across snapshots.
  public static Hashtable Look(string windowId, string filter, bool boxes, string query, string rid) {
    Hashtable window; IntPtr hwnd = Resolve(windowId, out window);
    Hashtable bounds = (Hashtable)window["bounds"];
    int originX = (int)bounds["x"], originY = (int)bounds["y"], width = (int)bounds["w"], height = (int)bounds["h"];
    bool asked = !String.IsNullOrEmpty(rid);
    Reading reading = new Reading(); reading.Interactive = filter == "interactive"; reading.Query = String.IsNullOrEmpty(query) ? null : query.Trim();
    bool seenOnly = reading.Query == null;
    AutomationElement tree;
    try {
      AutomationElement root = asked ? FindElement(hwnd, rid) : AutomationElement.FromHandle(hwnd);
      tree = ReadTree(root, seenOnly);
      if (!asked) foreach (IntPtr popup in Popups(hwnd)) { try { Walk(reading, ReadTree(AutomationElement.FromHandle(popup), seenOnly), 0, "", new List<Seen>(), true); } catch (ElementNotAvailableException) { } catch (InvalidOperationException) { } }
      int before = reading.All.Count;
      Walk(reading, tree, 0, "", new List<Seen>(), false);
      // Some programs call everything off screen; then all of it is better than nothing.
      if (seenOnly && reading.All.Count - before < 3) { reading.All.RemoveRange(before, reading.All.Count - before); Walk(reading, ReadTree(root, false), 0, "", new List<Seen>(), false); }
    }
    catch (CuaError) { throw; }
    catch (Exception) { throw new CuaError("window_unresolved", "UI Automation could not read this window. Try again, or try another visible window."); }

    // Too many: words go first, because a control that is not listed cannot be used at all.
    int controls = 0; foreach (Seen seen in reading.All) if (!seen.Word) controls++;
    int words = Math.Max(0, MostNodes - controls), texts = 0; bool focusSeen = false;
    List<object> nodes = new List<object>(); Dictionary<string, Hashtable> byRid = new Dictionary<string, Hashtable>();
    foreach (Seen seen in reading.All) {
      if (nodes.Count >= MostNodes || seen.Word && words-- <= 0) { reading.Cut = true; continue; }
      AutomationElement element = seen.Element; AutomationElement.AutomationElementInformation info = element.Cached;
      Hashtable node = new Hashtable(); string id;
      try { id = KeptId(element); } catch (Exception) { continue; }
      node["depth"] = seen.Depth; node["role"] = seen.Role; node["ref"] = "w" + nodes.Count; node["rid"] = id;
      if (info.HasKeyboardFocus) { node["focused"] = true; if (seen.Depth > 0) focusSeen = true; }
      // A password field shows its label (so the model can tell the person which field to fill), never its value.
      if (seen.Name.Length > 0) node["label"] = Clip(seen.Name, 120);
      node["enabled"] = info.IsEnabled;
      if (seen.Popup) node["popup"] = true;
      System.Windows.Rect box = info.BoundingRectangle;
      if (box.IsEmpty || info.IsOffscreen) { if (reading.Query != null || asked) node["offscreen"] = true; }
      else {
        // The middle of the part that is in the window: a long paragraph or a wide list has its own middle far outside.
        double fromX = Math.Max(box.X, originX), fromY = Math.Max(box.Y, originY), toX = Math.Min(box.Right, originX + width), toY = Math.Min(box.Bottom, originY + height);
        if (toX > fromX && toY > fromY) { Hashtable point = new Hashtable(); point["x"] = Math.Min(width - 1, (int)((fromX + toX) / 2) - originX); point["y"] = Math.Min(height - 1, (int)((fromY + toY) / 2) - originY); node["point"] = point; }
        if (boxes) { Hashtable size = new Hashtable(); size["x"] = (int)box.X - originX; size["y"] = (int)box.Y - originY; size["w"] = (int)box.Width; size["h"] = (int)box.Height; node["box"] = size; }
      }
      try { AddKeptState(element, seen.Role, node, asked && nodes.Count == 0 ? AskedText : info.HasKeyboardFocus ? FocusText : FieldText, ref texts); } catch (Exception) { }
      try { string[] actions = KeptActions(element, seen.Role); if (actions.Length > 0) node["actions"] = actions; } catch (Exception) { }
      Hold(id, element); byRid[id] = node; nodes.Add(node);
    }
    if (!focusSeen) { string focused = FocusedRid(hwnd); Hashtable node; if (focused != null && byRid.TryGetValue(focused, out node)) node["focused"] = true; }
    Hashtable result = new Hashtable();
    result["window"] = window; result["nodes"] = nodes.ToArray(); result["truncated"] = reading.Cut;
    if (reading.Query != null) result["matches"] = reading.Matches;
    Hashtable dialog = ModalDialog(hwnd);
    if (dialog != null) result["dialog"] = dialog;
    return result;
  }

  /// A new window is read once it has stopped growing; programs show their frame long before what is in it.
  static void WaitForContents(IntPtr hwnd, int most) {
    Stopwatch clock = Stopwatch.StartNew(); int last = -1;
    while (clock.ElapsedMilliseconds < most) {
      Thread.Sleep(120);
      int count = 0;
      try { Reading reading = new Reading(); Walk(reading, ReadTree(AutomationElement.FromHandle(hwnd), true), 0, "", new List<Seen>(), false); count = reading.All.Count; } catch (Exception) { }
      if (count > 3 && count == last) return;
      last = count;
    }
  }

  // ---- Pictures ----
  [DllImport("user32.dll", EntryPoint = "GetDpiForWindow")] static extern uint DpiOfWindow(IntPtr hwnd);
  [DllImport("user32.dll", EntryPoint = "MonitorFromWindow")] static extern IntPtr ScreenOfWindow(IntPtr hwnd, uint flags);
  /// How much larger than it draws itself a window is shown. Old programs know nothing of dense screens, so Windows enlarges
  /// what they draw; a picture that is asked of the program itself comes in its own size. 1 for all others.
  static double Enlarged(IntPtr hwnd) {
    try {
      uint own = DpiOfWindow(hwnd), x, y; IntPtr screen = ScreenOfWindow(hwnd, 2);
      if (own > 0 && screen != IntPtr.Zero && GetDpiForMonitor(screen, 0, out x, out y) == 0 && x > 0) return (double)x / own;
    } catch (Exception) { }
    return 1;
  }
  /// Dots of the screen a window is on for one of the usual size: 1, 1.5, 2.
  public static double Density(string windowId) {
    uint x, y; IntPtr screen = ScreenOfWindow(new IntPtr(Int64.Parse(windowId)), 2);
    return screen != IntPtr.Zero && GetDpiForMonitor(screen, 0, out x, out y) == 0 && x > 0 ? x / 96.0 : 1;
  }
  /// The window as it draws itself, whatever lies over it, in the size it has on the screen.
  static Bitmap Portrait(IntPtr hwnd, int width, int height, out bool drawn) {
    double enlarged = Enlarged(hwnd); int w = Math.Max(1, (int)Math.Round(width / enlarged)), h = Math.Max(1, (int)Math.Round(height / enlarged));
    Bitmap own = new Bitmap(w, h);
    // PW_RENDERFULLCONTENT: also what is drawn by the graphics card.
    using (Graphics g = Graphics.FromImage(own)) { IntPtr hdc = g.GetHdc(); try { drawn = PrintWindow(hwnd, hdc, 2); } finally { g.ReleaseHdc(hdc); } }
    if (w == width && h == height) return own;
    Bitmap shown = new Bitmap(width, height);
    using (own) using (Graphics g = Graphics.FromImage(shown)) {
      g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
      g.DrawImage(own, new Rectangle(0, 0, width, height));
    }
    return shown;
  }

  // ---- Bringing a window to the front ----
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);
  static bool CameToFront(IntPtr hwnd, int most) {
    // In front, and still there a moment later: some programs take the front back at once.
    for (Stopwatch clock = Stopwatch.StartNew(); ; ) {
      if (GetForegroundWindow() == hwnd) { Thread.Sleep(12); if (GetForegroundWindow() == hwnd) return true; }
      if (clock.ElapsedMilliseconds >= most) return false;
      Thread.Sleep(12);
    }
  }
  /// Windows gives the front only to a program that had the last input, so a helper in the background asks in several ways,
  /// the quiet ones first.
  static void BringToFront(IntPtr hwnd) {
    if (GetForegroundWindow() == hwnd) return;
    // The Start menu, the search and the notification centre keep the front for themselves until they are closed; Escape does that.
    if (ShellIsOpen()) {
      try { List<INPUT> escape = new List<INPUT>(); escape.Add(Key(0x1B, 0, 0)); escape.Add(Key(0x1B, 0, 2)); Send(escape); } catch (Exception) { }
      for (int i = 0; i < 20 && ShellIsOpen(); i++) Thread.Sleep(20);
      if (GetForegroundWindow() == hwnd && CameToFront(hwnd, 60)) return;
    }
    for (int round = 0; round < 2; round++) {
      SetForegroundWindow(hwnd);
      if (CameToFront(hwnd, 90)) return;
      // An empty movement of the pointer counts as input and does nothing (PowerToys does the same).
      try { List<INPUT> nothing = new List<INPUT>(); nothing.Add(Mouse(0, 0)); Send(nothing); } catch (Exception) { }
      SetForegroundWindow(hwnd);
      if (CameToFront(hwnd, 120)) return;
      // As a guest of the program that is in front.
      uint ignored, mine = GetCurrentThreadId(), front = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
      bool joined = front != 0 && front != mine && AttachThreadInput(mine, front, true);
      try { BringWindowToTop(hwnd); SetForegroundWindow(hwnd); } finally { if (joined) AttachThreadInput(mine, front, false); }
      if (CameToFront(hwnd, 120)) return;
      SwitchToThisWindow(hwnd, true);
      if (CameToFront(hwnd, 200)) return;
    }
  }
  static readonly HashSet<string> Shells = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "StartMenuExperienceHost", "SearchHost", "SearchApp", "SearchUI", "ShellExperienceHost" };
  static bool ShellIsOpen() {
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    try { using (Process front = Process.GetProcessById((int)pid)) return Shells.Contains(front.ProcessName); } catch (Exception) { return false; }
  }
  /// What is in front instead, for the message.
  static string FrontName() {
    IntPtr front = GetForegroundWindow(); uint pid;
    if (front == IntPtr.Zero) return " (no window is in front; the screen may be locked)";
    GetWindowThreadProcessId(front, out pid);
    return " (in front now: " + AppOf(pid) + ")";
  }

  // ---- Waiting for what was done ----
  /// Set for the steps of a batch that are followed by another one: nobody reads the window between them.
  public static bool Quick = false;
  /// Until the window has answered and stands still: soon when something changed, a little longer when nothing did.
  static void SettleAfterAction(IntPtr hwnd, AutomationElement target, string beforeFp) {
    Stopwatch clock = Stopwatch.StartNew(); string last = null; int same = 0;
    Thread.Sleep(Quick ? 25 : 70);
    for (;;) {
      string now = WindowFingerprint(hwnd, target);
      if (now == "gone") return;
      same = now == last ? same + 1 : 0; last = now;
      bool changed = beforeFp != null && now != beforeFp;
      long passed = clock.ElapsedMilliseconds;
      if (passed >= (Quick ? 300 : 900) || same >= (Quick ? 1 : 2) && (changed || passed >= (Quick ? 70 : 240))) return;
      Thread.Sleep(Quick ? 15 : 30);
    }
  }
  /// The text that stands before the caret, or the value of the field with the keyboard.
  static string TextAtCaret(int length) {
    AutomationElement focused = AutomationElement.FocusedElement; object pattern;
    if (focused == null || Secret(focused.Current)) return null;
    if (focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
      TextPatternRange[] selected = ((TextPattern)pattern).GetSelection();
      if (selected != null && selected.Length == 1) {
        TextPatternRange range = selected[0].Clone();
        range.MoveEndpointByRange(TextPatternRangeEndpoint.Start, selected[0], TextPatternRangeEndpoint.End);
        range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -length);
        return range.GetText(length * 2);
      }
    }
    return focused.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ? ((ValuePattern)pattern).Current.Value : null;
  }
  /// SendInput returns before the program has read the keys. True once the end of the text is where it was typed.
  static bool WaitForTyped(string value, int most) {
    string line = value.TrimEnd().Replace("\r", "\n"); line = line.Substring(line.LastIndexOf('\n') + 1);
    string tail = line.Length > 12 ? line.Substring(line.Length - 12) : line;
    Stopwatch clock = Stopwatch.StartNew();
    Thread.Sleep(30);
    while (tail.Length > 0 && clock.ElapsedMilliseconds < most) {
      try { string now = TextAtCaret(tail.Length + 4); if (now != null && now.IndexOf(tail, StringComparison.Ordinal) >= 0) return true; } catch (Exception) { }
      Thread.Sleep(35);
    }
    return false;
  }

  // ---- Answers ----
  /// JSON of what the commands return. ConvertTo-Json of Windows PowerShell takes longer for a tree than reading the window does.
  public static string Json(object value) { StringBuilder text = new StringBuilder(16 * 1024); Json(text, value); return text.ToString(); }
  static void Json(StringBuilder text, object value) {
    if (value == null) { text.Append("null"); return; }
    string word = value as string;
    if (word != null) {
      text.Append('"');
      for (int i = 0; i < word.Length; i++) {
        char letter = word[i];
        if (letter == '"' || letter == '\\') text.Append('\\').Append(letter);
        // Half of a pair of characters is no character.
        else if (letter < ' ' || letter == '\u2028' || letter == '\u2029' || letter == '\ufeff' || Char.IsSurrogate(letter) && !(Char.IsHighSurrogate(letter) ? i + 1 < word.Length && Char.IsLowSurrogate(word[i + 1]) : i > 0 && Char.IsHighSurrogate(word[i - 1])))
          text.Append("\\u").Append(((int)letter).ToString("x4"));
        else text.Append(letter);
      }
      text.Append('"'); return;
    }
    if (value is bool) { text.Append((bool)value ? "true" : "false"); return; }
    if (value is double || value is float) { double number = Convert.ToDouble(value); text.Append(Double.IsNaN(number) || Double.IsInfinity(number) ? "null" : number.ToString("R", System.Globalization.CultureInfo.InvariantCulture)); return; }
    if (value is int || value is long || value is uint || value is short || value is byte) { text.Append(Convert.ToInt64(value).ToString(System.Globalization.CultureInfo.InvariantCulture)); return; }
    // PowerShell wraps what its own functions return.
    if (value.GetType().FullName == "System.Management.Automation.PSObject") { Json(text, value.GetType().GetProperty("BaseObject").GetValue(value, null)); return; }
    IDictionary map = value as IDictionary;
    if (map != null) {
      text.Append('{'); bool first = true;
      foreach (DictionaryEntry entry in map) { if (!first) text.Append(','); first = false; Json(text, entry.Key.ToString()); text.Append(':'); Json(text, entry.Value); }
      text.Append('}'); return;
    }
    IEnumerable list = value as IEnumerable;
    if (list != null) { text.Append('['); bool first = true; foreach (object item in list) { if (!first) text.Append(','); first = false; Json(text, item); } text.Append(']'); return; }
    Json(text, value.ToString());
  }
}
