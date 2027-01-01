// Makes the picture of a window easy to read for the text recognition of Windows (windows-words.ps1); C# 5.
//
// That recognition is made for pages of text. It passes over light letters on a coloured button, and over any word of one or
// two letters that stands alone, which is what most buttons of a Chinese program have. So everything is turned into black on
// white first, and what was passed over is laid out once more, three times side by side, which makes a line of it.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class XnWords {
  /// Over so many pixels the ground is taken as one colour.
  const int Block = 48, Cell = 6, Copies = 3, Gap = 18, Margin = 30, MostRest = 48;
  static byte[] ink; static int width, height;

  static byte[] Brightness(Bitmap source) {
    int w = source.Width, h = source.Height; byte[] light = new byte[w * h], row = new byte[w * 4];
    BitmapData data = source.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    try {
      for (int y = 0; y < h; y++) {
        Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row, 0, row.Length);
        for (int x = 0; x < w; x++) light[y * w + x] = (byte)((row[x * 4] * 29 + row[x * 4 + 1] * 150 + row[x * 4 + 2] * 77) >> 8);
      }
    } finally { source.UnlockBits(data); }
    return light;
  }
  static byte[] Save(byte[] grey, int w, int h) {
    using (Bitmap made = new Bitmap(w, h, PixelFormat.Format32bppRgb)) {
      BitmapData data = made.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppRgb); byte[] row = new byte[w * 4];
      try {
        for (int y = 0; y < h; y++) {
          for (int x = 0; x < w; x++) { byte value = grey[y * w + x]; row[x * 4] = value; row[x * 4 + 1] = value; row[x * 4 + 2] = value; }
          Marshal.Copy(row, 0, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row.Length);
        }
      } finally { made.UnlockBits(data); }
      using (MemoryStream stream = new MemoryStream()) { made.Save(stream, ImageFormat.Bmp); return stream.ToArray(); }
    }
  }

  /// The picture `factor` times as large, with everything that stands out from the ground around it in black on white.
  public static byte[] Even(byte[] png, double factor) {
    using (MemoryStream stream = new MemoryStream(png)) using (Image source = Image.FromStream(stream)) {
      width = Math.Max(1, (int)Math.Round(source.Width * factor)); height = Math.Max(1, (int)Math.Round(source.Height * factor));
      byte[] light;
      using (Bitmap sized = new Bitmap(width, height, PixelFormat.Format32bppRgb)) {
        using (Graphics g = Graphics.FromImage(sized)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.DrawImage(source, new Rectangle(0, 0, width, height)); }
        light = Brightness(sized);
      }
      int across = (width + Block - 1) / Block, down = (height + Block - 1) / Block; int[] ground = new int[across * down], count = new int[32];
      for (int by = 0; by < down; by++) for (int bx = 0; bx < across; bx++) {
        Array.Clear(count, 0, count.Length); int bottom = Math.Min(height, (by + 1) * Block), right = Math.Min(width, (bx + 1) * Block), best = 0;
        for (int y = by * Block; y < bottom; y += 2) for (int x = bx * Block; x < right; x += 2) count[light[y * width + x] >> 3]++;
        for (int i = 1; i < count.Length; i++) if (count[i] > count[best]) best = i;
        ground[by * across + bx] = best * 8 + 4;
      }
      ink = new byte[light.Length];
      for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) { int at = y * width + x, far = Math.Abs(light[at] - ground[(y / Block) * across + x / Block]); ink[at] = (byte)(far < 14 ? 255 : Math.Max(0, 255 - far * 5 / 2)); }
      return Save(ink, width, height);
    }
  }
  public static int Width { get { return width; } }
  public static int Height { get { return height; } }

  /// Spots as large as a word that none of the known boxes (x, y, w, h, one after the other) covers.
  static List<Rectangle> Missed(int[] known) {
    int across = (width + Cell - 1) / Cell, down = (height + Cell - 1) / Cell; bool[] dark = new bool[across * down], taken = new bool[across * down];
    for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) if (ink[y * width + x] < 128) dark[(y / Cell) * across + x / Cell] = true;
    List<Rectangle> found = new List<Rectangle>(); Queue<int> next = new Queue<int>();
    for (int start = 0; start < dark.Length && found.Count < 400; start++) {
      if (!dark[start] || taken[start]) continue;
      int left = across, top = down, right = -1, bottom = -1; taken[start] = true; next.Enqueue(start);
      while (next.Count > 0) {
        int at = next.Dequeue(), cx = at % across, cy = at / across; left = Math.Min(left, cx); right = Math.Max(right, cx); top = Math.Min(top, cy); bottom = Math.Max(bottom, cy);
        // Letters of one word stand close beside each other, lines do not stand as close one above the other.
        for (int dy = -1; dy <= 1; dy++) for (int dx = -2; dx <= 2; dx++) {
          int nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= across || ny >= down) continue;
          int to = ny * across + nx; if (dark[to] && !taken[to]) { taken[to] = true; next.Enqueue(to); }
        }
      }
      Rectangle spot = Tight(new Rectangle(left * Cell, top * Cell, (right - left + 1) * Cell, (bottom - top + 1) * Cell));
      if (spot.Height < 14 || spot.Height > 96 || spot.Width < 16 || spot.Width > 420) continue;
      int covered = 0;
      for (int i = 0; i + 3 < known.Length; i += 4) { Rectangle both = Rectangle.Intersect(spot, new Rectangle(known[i], known[i + 1], known[i + 2], known[i + 3])); covered += both.Width * both.Height; }
      if (covered * 4 < spot.Width * spot.Height) found.Add(spot);
    }
    if (found.Count > MostRest) found.RemoveRange(MostRest, found.Count - MostRest);
    return found;
  }
  static Rectangle Tight(Rectangle spot) {
    int left = Math.Min(width, spot.Right), top = Math.Min(height, spot.Bottom), right = spot.Left, bottom = spot.Top;
    for (int y = spot.Top; y < Math.Min(height, spot.Bottom); y++) for (int x = spot.Left; x < Math.Min(width, spot.Right); x++) if (ink[y * width + x] < 128) { left = Math.Min(left, x); right = Math.Max(right, x + 1); top = Math.Min(top, y); bottom = Math.Max(bottom, y + 1); }
    return right > left && bottom > top ? Rectangle.FromLTRB(left, top, right, bottom) : Rectangle.Empty;
  }

  /// A page with the passed over spots, each three times in a row of its own; null when there are none. `Rows` says where: the
  /// upper and lower edge of a row, the place of the first copy and the distance to the next, and the spot it was taken from.
  public static byte[] Rest(int[] known) {
    List<Rectangle> spots = Missed(known); List<int> rows = new List<int>(); Rows = new int[0];
    if (spots.Count == 0) return null;
    int wide = 0, high = Margin; foreach (Rectangle spot in spots) { wide = Math.Max(wide, spot.Width); high += spot.Height + Margin; }
    wide = 2 * Margin + Copies * (wide + Gap); byte[] page = new byte[wide * high]; for (int i = 0; i < page.Length; i++) page[i] = 255;
    int down = Margin;
    foreach (Rectangle spot in spots) {
      int black = 0; for (int y = spot.Top; y < spot.Bottom; y++) for (int x = spot.Left; x < spot.Right; x++) if (ink[y * width + x] < 128) black++;
      // A button smaller than a block came out as a black box with white letters.
      bool turned = black * 100 > spot.Width * spot.Height * 55;
      for (int copy = 0; copy < Copies; copy++) for (int y = 0; y < spot.Height; y++) for (int x = 0; x < spot.Width; x++) { byte value = ink[(spot.Top + y) * width + spot.Left + x]; page[(down + y) * wide + Margin + copy * (spot.Width + Gap) + x] = turned ? (byte)(255 - value) : value; }
      rows.AddRange(new int[] { down - Margin / 2, down + spot.Height + Margin / 2, Margin, spot.Width + Gap, spot.X, spot.Y, spot.Width, spot.Height }); down += spot.Height + Margin;
    }
    Rows = rows.ToArray();
    return Save(page, wide, high);
  }
  public static int[] Rows = new int[0];
}
