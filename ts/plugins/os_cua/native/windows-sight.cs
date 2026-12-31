// What can be seen of a window: every control and every word that is on the screen now, in reading order of the tree, with its
// place and its state. Loaded by both Windows helpers (windows-worker.ps1 and windows-ax-guard.ps1); C# 5.
//
// Windows is asked once for all of it, with the properties in the same answer, and leaves out itself what is scrolled away.
// Walking the tree step by step stops at some depth or some number, and then the search result in front of the person is
// missing while the footer of the page, fifty screens further down, is there.
//
// What was read stays at hand: one of these elements can be looked at again, given the keyboard and pressed.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class XnSight {
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);

  const int MostText = 120, MostValue = 120, PressWaitMs = 1500;
  static readonly ControlType[] Wanted = {
    ControlType.Button, ControlType.CheckBox, ControlType.ComboBox, ControlType.Edit, ControlType.Hyperlink, ControlType.ListItem, ControlType.MenuItem, ControlType.RadioButton,
    ControlType.Slider, ControlType.Spinner, ControlType.TabItem, ControlType.TreeItem, ControlType.Document, ControlType.SplitButton, ControlType.DataItem, ControlType.List, ControlType.Tree,
    ControlType.Tab, ControlType.Menu, ControlType.MenuBar, ControlType.ProgressBar, ControlType.Text, ControlType.HeaderItem, ControlType.StatusBar, ControlType.Window, ControlType.Image };
  static CacheRequest cache;
  static Condition seen;
  /// The elements of the last look and of the one before, by their ids.
  static Dictionary<string, AutomationElement> now = new Dictionary<string, AutomationElement>(), before = new Dictionary<string, AutomationElement>();

  /// Physical pixels, so that places agree with the frames of the windows on a scaled display.
  public static void Init() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
    SetProcessDPIAware();
  }
  static void Prepare() {
    if (cache != null) return;
    List<Condition> kinds = new List<Condition>();
    foreach (ControlType kind in Wanted) kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, kind));
    seen = new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty, false), new PropertyCondition(AutomationElement.IsControlElementProperty, true), new OrCondition(kinds.ToArray()));
    CacheRequest all = new CacheRequest();
    // Everything that is asked for comes along in the answer; no element is called back one by one.
    all.AutomationElementMode = AutomationElementMode.Full; all.TreeScope = TreeScope.Element; all.TreeFilter = Automation.RawViewCondition;
    foreach (AutomationProperty property in new AutomationProperty[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty,
      AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty, AutomationElement.RuntimeIdProperty, AutomationElement.NativeWindowHandleProperty, AutomationElement.HelpTextProperty,
      ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, RangeValuePattern.ValueProperty }) all.Add(property);
    cache = all;
  }

  static string ClassOf(IntPtr window) { StringBuilder text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  /// The window style of a classic password box; elsewhere the bit has other meanings.
  static bool Secret(int window) { IntPtr handle = new IntPtr(window); return window != 0 && ClassOf(handle).IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 && (GetWindowLong(handle, -16) & 0x20) != 0; }

  static void Text(StringBuilder json, string key, string value, int most) {
    json.Append(",\"").Append(key).Append("\":\"");
    int count = 0;
    foreach (char letter in value) {
      if (++count > most) break;
      if (letter == '"' || letter == '\\') json.Append('\\').Append(letter);
      else if (letter < ' ' || letter == '\u2028' || letter == '\u2029') json.Append(' ');
      // Half of a pair of characters is no character.
      else if (count == most && Char.IsHighSurrogate(letter)) break;
      else json.Append(letter);
    }
    json.Append('"');
  }
  static object Has(AutomationElement element, AutomationProperty property) { object value = element.GetCachedPropertyValue(property, true); return value == AutomationElement.NotSupported ? null : value; }
  static string RoleOf(AutomationElement element) { return element.Cached.ControlType.ProgrammaticName.Replace("ControlType.", ""); }
  static string NameOf(AutomationElement element) { string name = (element.Cached.Name ?? "").Trim(); return name.Length > 0 ? name : (element.Cached.HelpText ?? "").Trim(); }

  /// Its name and its state: values of fields, never of a password field.
  static void State(StringBuilder json, AutomationElement element, string role) {
    AutomationElement.AutomationElementInformation info = element.Cached; string name = NameOf(element); object value;
    json.Append(",\"enabled\":").Append(info.IsEnabled ? "true" : "false");
    if (name.Length > 0) Text(json, "label", name, MostText);
    if (info.HasKeyboardFocus) json.Append(",\"focused\":true");
    if (info.IsPassword || Secret(info.NativeWindowHandle)) json.Append(",\"password\":true");
    else if ((role == "Edit" || role == "ComboBox" || role == "Spinner" || role == "Document") && (value = Has(element, ValuePattern.ValueProperty)) is string && ((string)value).Length > 0) Text(json, "value", (string)value, MostValue);
    else if ((role == "Slider" || role == "Spinner" || role == "ProgressBar") && (value = Has(element, RangeValuePattern.ValueProperty)) is double) Text(json, "value", ((double)value).ToString("0.###", CultureInfo.InvariantCulture), MostValue);
    if ((role == "CheckBox" || role == "Button" || role == "MenuItem") && (value = Has(element, TogglePattern.ToggleStateProperty)) is ToggleState) json.Append(",\"toggle\":\"").Append((ToggleState)value == ToggleState.On ? "on" : (ToggleState)value == ToggleState.Off ? "off" : "mixed").Append('"');
    if ((role == "ListItem" || role == "RadioButton" || role == "TabItem" || role == "TreeItem" || role == "DataItem") && (value = Has(element, SelectionItemPattern.IsSelectedProperty)) is bool) json.Append(",\"selected\":").Append((bool)value ? "true" : "false");
    if ((role == "ComboBox" || role == "TreeItem" || role == "MenuItem" || role == "SplitButton" || role == "Button") && (value = Has(element, ExpandCollapsePattern.ExpandCollapseStateProperty)) is ExpandCollapseState && (ExpandCollapseState)value != ExpandCollapseState.LeafNode)
      json.Append(",\"expanded\":").Append((ExpandCollapseState)value == ExpandCollapseState.Collapsed ? "false" : "true");
  }
  static void Place(StringBuilder json, string key, int x, int y) { json.Append(",\"").Append(key).Append("\":{\"x\":").Append(x).Append(",\"y\":").Append(y); }

  /// JSON as a snapshot has it: "nodes":[{depth,ref,rid,role,label,enabled,point,box,...}],"truncated":bool. Places are points of
  /// the frame that lies at `left`, `top` on the screen. `joint` stands between the numbers of an element's id.
  public static string Read(IntPtr window, int most, string joint, int left, int top, int width, int height) {
    Prepare();
    AutomationElementCollection found;
    using (cache.Activate()) { found = AutomationElement.FromHandle(window).FindAll(TreeScope.Element | TreeScope.Descendants, seen); }
    int total = found.Count, controls = 0, shown = 0;
    foreach (AutomationElement element in found) { ControlType kind = element.Cached.ControlType; if (kind != ControlType.Text && kind != ControlType.Image) controls++; }
    // Too many: words go first, because a control that is not listed cannot be used at all.
    int wordsLeft = Math.Max(0, most - controls); bool cut = false;
    Dictionary<string, AutomationElement> held = new Dictionary<string, AutomationElement>();
    StringBuilder json = new StringBuilder("\"nodes\":[", 64 * 1024);
    foreach (AutomationElement element in found) {
      System.Windows.Rect box = element.Cached.BoundingRectangle; string role = RoleOf(element);
      bool word = role == "Text" || role == "Image";
      if (box.IsEmpty || box.Width < 1 || box.Height < 1 || word && (element.Cached.Name ?? "").Trim().Length == 0) continue;
      if (word && wordsLeft <= 0 || shown >= most) { cut = true; continue; }
      if (word) wordsLeft--;
      int[] id = element.GetRuntimeId(); string[] parts = new string[id.Length];
      for (int k = 0; k < id.Length; k++) parts[k] = id[k].ToString(CultureInfo.InvariantCulture);
      string rid = String.Join(joint, parts); held[rid] = element;
      if (shown > 0) json.Append(',');
      json.Append("{\"depth\":0,\"ref\":\"w").Append(shown++).Append("\",\"role\":\"").Append(role).Append("\",\"rid\":\"").Append(rid).Append('"');
      int x = (int)Math.Round(box.X) - left, y = (int)Math.Round(box.Y) - top, w = (int)Math.Round(box.Width), h = (int)Math.Round(box.Height);
      // The middle of the part that is in the window: a long paragraph or a wide list has its own middle far below.
      int fromX = Math.Max(x, 0), fromY = Math.Max(y, 0), toX = Math.Min(x + w, width), toY = Math.Min(y + h, height);
      if (toX > fromX && toY > fromY) { Place(json, "point", (fromX + toX) / 2, (fromY + toY) / 2); json.Append('}'); }
      Place(json, "box", x, y); json.Append(",\"w\":").Append(w).Append(",\"h\":").Append(h).Append('}');
      State(json, element, role);
      json.Append('}');
    }
    before = now; now = held;
    return json.Append("],\"truncated\":").Append(cut ? "true" : "false").ToString();
  }

  /// What the screen shows at this place, no larger than `most` on its longer side: "width":..,"height":..,"png":"..". Taking it off
  /// the screen and making it smaller costs a tenth of a second; a full picture of a large window costs five times that, and more
  /// again on its way to the model. Empty when something lies over the window (`window` 0: a whole screen) or nothing is drawn.
  public static string Picture(IntPtr window, int x, int y, int width, int height, int most) {
    if (width < 8 || height < 8) return "";
    if (window != IntPtr.Zero) {
      if (GetForegroundWindow() != window) return "";
      for (int i = 1; i < 6; i++) for (int k = 1; k < 6; k++) { POINT at = new POINT(); at.X = x + width * i / 6; at.Y = y + height * k / 6; if (GetAncestor(WindowFromPoint(at), 2) != window) return ""; }
    }
    double scale = Math.Min(1.0, (double)most / Math.Max(width, height)); int w = Math.Max(1, (int)Math.Round(width * scale)), h = Math.Max(1, (int)Math.Round(height * scale));
    using (Bitmap full = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
      using (Graphics copy = Graphics.FromImage(full)) copy.CopyFromScreen(x, y, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
      Color first = full.GetPixel(width / 2, height / 2); bool drawn = false;
      for (int i = 1; i < 24 && !drawn; i++) for (int k = 1; k < 24 && !drawn; k++) drawn = full.GetPixel(width * i / 24, height * k / 24) != first;
      if (!drawn) return "";
      using (Bitmap small = scale < 1.0 ? new Bitmap(w, h, PixelFormat.Format24bppRgb) : null) {
        if (small != null) using (Graphics draw = Graphics.FromImage(small)) { draw.InterpolationMode = InterpolationMode.HighQualityBilinear; draw.PixelOffsetMode = PixelOffsetMode.HighQuality; draw.CompositingMode = CompositingMode.SourceCopy; draw.DrawImage(full, new Rectangle(0, 0, w, h)); }
        using (MemoryStream png = new MemoryStream()) { (small ?? full).Save(png, ImageFormat.Png); return "\"width\":" + w + ",\"height\":" + h + ",\"png\":\"" + Convert.ToBase64String(png.GetBuffer(), 0, (int)png.Length) + "\""; }
      }
    }
  }

  static AutomationElement Find(string id) { AutomationElement element; return now.TryGetValue(id, out element) || before.TryGetValue(id, out element) ? element : null; }
  /// One of the elements that were read, as it is now: "role":..,"label":..,...; empty when it is gone.
  public static string Element(string id) {
    AutomationElement element = Find(id);
    if (element == null) return "";
    try {
      element = element.GetUpdatedCache(cache);
      string role = RoleOf(element); StringBuilder json = new StringBuilder("\"role\":\"").Append(role).Append('"');
      State(json, element, role);
      return json.ToString();
    } catch (Exception) { return ""; }
  }
  /// Gives it the keyboard. False: it is gone, or it takes none.
  public static bool Focus(string id) {
    AutomationElement element = Find(id);
    if (element == null) return false;
    try { element.SetFocus(); return true; } catch (Exception) { return false; }
  }
  /// Presses it without the pointer, where it offers that. A dialog that opens keeps such a call busy until it is closed, so
  /// nobody waits for its end longer than a moment. False: it offers nothing, or it is gone.
  public static bool Press(string id) {
    AutomationElement element = Find(id); object pattern; ThreadStart call = null;
    if (element == null) return false;
    try {
      if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { InvokePattern invoke = (InvokePattern)pattern; call = delegate { invoke.Invoke(); }; }
      else if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) { TogglePattern toggle = (TogglePattern)pattern; call = delegate { toggle.Toggle(); }; }
      else if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) { SelectionItemPattern item = (SelectionItemPattern)pattern; call = delegate { item.Select(); }; }
      else if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) { ExpandCollapsePattern fold = (ExpandCollapsePattern)pattern; call = delegate { if (fold.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) fold.Expand(); else fold.Collapse(); }; }
    } catch (Exception) { return false; }
    if (call == null) return false;
    bool failed = false; ThreadStart run = call;
    Thread thread = new Thread(delegate() { try { run(); } catch (Exception) { failed = true; } });
    thread.IsBackground = true; thread.Start();
    return !thread.Join(PressWaitMs) || !failed;
  }
}
