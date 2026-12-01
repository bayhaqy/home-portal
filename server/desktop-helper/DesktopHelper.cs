// DesktopHelper — screen capture + input injection helper for the browser
// Remote Desktop (server/desktop.js). One process per viewer connection.
//
// Build: server/desktop-helper/build.ps1 (csc.exe from .NET Framework 4.x,
// C# 5 syntax only — no string interpolation / ?. / nameof).
//
// stdout: binary messages  [u8 type][u32 LE length][payload]
//   1 INFO      UTF-8 JSON {"w","h","sw","sh","scale","monitor","monitors":[...]}
//   2 FRAME     u32 seq, u16 count, u16 curX, u16 curY (frame px, 0xFFFF = hidden),
//               then count x { u16 x, u16 y, u16 w, u16 h, u32 len, JPEG bytes }
//   3 STATUS    UTF-8 text: "ok" | "blocked" (capture failed: lock screen / UAC)
//   4 LOG       UTF-8 text (diagnostics)
//   5 CLIPBOARD UTF-8 text (reply to "clipget")
//
// stdin: UTF-8 text lines "<cmd> [args]" (numbers use '.' decimals)
//   mm <nx> <ny>        absolute move, normalized 0..1 within the captured monitor
//   md <b> / mu <b>     button down/up: 0 left, 1 middle, 2 right, 3 X1, 4 X2
//   wh <dy> <dx>        wheel delta (120 = one notch, positive dy = up)
//   kd <vk> / ku <vk>   virtual-key down/up
//   combo <vk,vk,...>   press in order, release in reverse
//   text <base64 utf8>  Unicode text (KEYEVENTF_UNICODE), \n => Enter
//   releaseall          release every key/button this helper pressed
//   clipget             -> CLIPBOARD message
//   clipset <base64>    set clipboard text
//   ack                 one frame credit (client drew a frame)
//   refresh             next frame is a full frame
//   cfg <q> <fps> <scalePct>
//   monitor <index>
//   indicator <viewonly 0|1>
//   lock                LockWorkStation()
// Exits when stdin closes.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace PortalDesktop
{
    static class N
    {
        [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
        [DllImport("gdi32.dll")] public static extern bool GdiFlush();
        [DllImport("gdi32.dll")] public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
        [DllImport("gdi32.dll")] public static extern int GetObject(IntPtr h, int size, ref BITMAP bm);
        [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO ci);
        [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO ii);
        [DllImport("user32.dll")] public static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr hIcon, int w, int h, int step, IntPtr brush, int flags);
        [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [StructLayout(LayoutKind.Sequential)] public struct POINTPX { public int x; public int y; }
        [DllImport("user32.dll")] public static extern bool GetPhysicalCursorPos(out POINTPX pt);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
        [DllImport("user32.dll")] public static extern bool LockWorkStation();
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        public delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data);
        [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr hMon, ref MONITORINFO mi);

        public const uint SRCCOPY = 0x00CC0020, CAPTUREBLT = 0x40000000;
        public const int HALFTONE = 4;

        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
        [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
        [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }
        [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
        [StructLayout(LayoutKind.Sequential)] public struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }
        [StructLayout(LayoutKind.Sequential)] public struct BITMAPINFOHEADER
        {
            public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
        }
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
        [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }
    }

    class MonitorDesc { public int X, Y, W, H; public bool Primary; }

    // ------------------------------------------------------------------
    // Raw COM vtable calls for DXGI Desktop Duplication (no SharpDX).
    static class Com
    {
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int QIFn(IntPtr self, ref Guid iid, out IntPtr obj);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate uint ReleaseFn(IntPtr self);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int EnumFn(IntPtr self, uint i, out IntPtr obj);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int GetDescFn(IntPtr self, IntPtr desc);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate void DupGetDescFn(IntPtr self, IntPtr desc);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int DuplicateOutputFn(IntPtr self, IntPtr device, out IntPtr dup);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int CreateTex2DFn(IntPtr self, IntPtr desc, IntPtr init, out IntPtr tex);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int AcquireFn(IntPtr self, uint timeout, IntPtr info, out IntPtr res);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int RectsFn(IntPtr self, uint size, IntPtr buf, out uint required);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int ReleaseFrameFn(IntPtr self);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int MapFn(IntPtr self, IntPtr res, uint sub, uint type, uint flags, IntPtr mapped);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate void UnmapFn(IntPtr self, IntPtr res, uint sub);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate void CopyRegionFn(IntPtr self, IntPtr dst, uint dstSub, uint x, uint y, uint z, IntPtr src, uint srcSub, IntPtr box);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate void CopyResFn(IntPtr self, IntPtr dst, IntPtr src);

        [DllImport("dxgi.dll")] public static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr factory);
        [DllImport("d3d11.dll")] public static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint numLevels, uint sdk, out IntPtr device, out int level, out IntPtr context);
        [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")] public static extern void CopyMemory(IntPtr dst, IntPtr src, UIntPtr len);

        public static Guid IID_IDXGIFactory1 = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        public static Guid IID_IDXGIOutput1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
        public static Guid IID_ID3D11Texture2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");

        public static T Fn<T>(IntPtr obj, int idx) where T : class
        {
            IntPtr vt = Marshal.ReadIntPtr(obj);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vt, idx * IntPtr.Size), typeof(T));
        }
        public static void Release(ref IntPtr p)
        {
            if (p != IntPtr.Zero) { try { Fn<ReleaseFn>(p, 2)(p); } catch { } p = IntPtr.Zero; }
        }
        public const int WAIT_TIMEOUT = unchecked((int)0x887A0027);
        public const int E_ACCESSDENIED = unchecked((int)0x80070005);
    }

    sealed class DxgiSource : IDisposable
    {
        IntPtr device, context, dup, staging;
        readonly int w, h;
        Com.AcquireFn acquire; Com.RectsFn dirtyRects, moveRects; Com.ReleaseFrameFn releaseFrame;
        Com.MapFn map; Com.UnmapFn unmap; Com.CopyRegionFn copyRegion; Com.CopyResFn copyRes; Com.QIFn qi;
        readonly IntPtr info = Marshal.AllocHGlobal(64);
        readonly IntPtr box = Marshal.AllocHGlobal(24);
        readonly IntPtr mapped = Marshal.AllocHGlobal(16);
        IntPtr meta = IntPtr.Zero; int metaSize;
        bool needFull = true;
        public bool HasImage;
        public readonly List<Rectangle> Rects = new List<Rectangle>();

        DxgiSource(int w, int h) { this.w = w; this.h = h; }

        /// <summary>Returns null and an HRESULT on failure.</summary>
        public static DxgiSource TryCreate(MonitorDesc m, out int hr)
        {
            hr = 0;
            IntPtr factory = IntPtr.Zero;
            hr = Com.CreateDXGIFactory1(ref Com.IID_IDXGIFactory1, out factory);
            if (hr < 0) return null;
            IntPtr desc = Marshal.AllocHGlobal(256);
            try
            {
                for (uint a = 0; ; a++)
                {
                    IntPtr adapter;
                    if (Com.Fn<Com.EnumFn>(factory, 7)(factory, a, out adapter) < 0) break;
                    try
                    {
                        for (uint o = 0; ; o++)
                        {
                            IntPtr output;
                            if (Com.Fn<Com.EnumFn>(adapter, 7)(adapter, o, out output) < 0) break;
                            try
                            {
                                if (Com.Fn<Com.GetDescFn>(output, 7)(output, desc) < 0) continue;
                                int l = Marshal.ReadInt32(desc, 64), t = Marshal.ReadInt32(desc, 68), r = Marshal.ReadInt32(desc, 72), b = Marshal.ReadInt32(desc, 76);
                                int rot = Marshal.ReadInt32(desc, 84);
                                if (l != m.X || t != m.Y || r - l != m.W || b - t != m.H) continue;
                                if (rot > 1) { hr = -1; return null; } // rotated: use GDI
                                return Create(adapter, output, m, out hr);
                            }
                            finally { Com.Release(ref output); }
                        }
                    }
                    finally { Com.Release(ref adapter); }
                }
                if (hr == 0) hr = -1;
                return null;
            }
            finally { Marshal.FreeHGlobal(desc); Com.Release(ref factory); }
        }

        static DxgiSource Create(IntPtr adapter, IntPtr output, MonitorDesc m, out int hr)
        {
            DxgiSource s = new DxgiSource(m.W, m.H);
            IntPtr output1 = IntPtr.Zero;
            try
            {
                int lvl;
                hr = Com.D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out s.device, out lvl, out s.context);
                if (hr < 0) { s.Dispose(); return null; }
                hr = Com.Fn<Com.QIFn>(output, 0)(output, ref Com.IID_IDXGIOutput1, out output1);
                if (hr < 0) { s.Dispose(); return null; }
                hr = Com.Fn<Com.DuplicateOutputFn>(output1, 22)(output1, s.device, out s.dup);
                if (hr < 0) { s.Dispose(); return null; }
                IntPtr td = Marshal.AllocHGlobal(44);
                try
                {
                    int[] v = { m.W, m.H, 1, 1, 87 /*B8G8R8A8_UNORM*/, 1, 0, 3 /*STAGING*/, 0, 0x20000 /*CPU_READ*/, 0 };
                    Marshal.Copy(v, 0, td, v.Length);
                    hr = Com.Fn<Com.CreateTex2DFn>(s.device, 5)(s.device, td, IntPtr.Zero, out s.staging);
                }
                finally { Marshal.FreeHGlobal(td); }
                if (hr < 0) { s.Dispose(); return null; }
                s.acquire = Com.Fn<Com.AcquireFn>(s.dup, 8);
                s.dirtyRects = Com.Fn<Com.RectsFn>(s.dup, 9);
                s.moveRects = Com.Fn<Com.RectsFn>(s.dup, 10);
                s.releaseFrame = Com.Fn<Com.ReleaseFrameFn>(s.dup, 14);
                s.map = Com.Fn<Com.MapFn>(s.context, 14);
                s.unmap = Com.Fn<Com.UnmapFn>(s.context, 15);
                s.copyRegion = Com.Fn<Com.CopyRegionFn>(s.context, 46);
                s.copyRes = Com.Fn<Com.CopyResFn>(s.context, 47);
                s.qi = Com.Fn<Com.QIFn>(s.dup, 0);
                return s;
            }
            finally { Com.Release(ref output1); }
        }

        /// <summary>
        /// 1 = desktop image changed (Rects filled, dst updated), 0 = nothing new,
        /// -2 = access lost (recreate).
        /// </summary>
        public int Acquire(int timeoutMs, IntPtr dst, int dstStride)
        {
            Rects.Clear();
            IntPtr res;
            int hr = acquire(dup, (uint)Math.Max(0, timeoutMs), info, out res);
            if (hr == Com.WAIT_TIMEOUT) return 0;
            if (hr < 0) return -2;
            IntPtr tex = IntPtr.Zero;
            try
            {
                long present = Marshal.ReadInt64(info, 0);
                if (present == 0) return 0; // pointer-only update
                int metaTotal = Marshal.ReadInt32(info, 40);
                bool full = needFull;
                if (!full && metaTotal > 0)
                {
                    if (metaSize < metaTotal) { if (meta != IntPtr.Zero) Marshal.FreeHGlobal(meta); metaSize = metaTotal; meta = Marshal.AllocHGlobal(metaSize); }
                    uint req;
                    if (moveRects(dup, (uint)metaSize, meta, out req) >= 0)
                        for (int i = 0; i < (int)req / 24; i++) AddRect(meta, i * 24 + 8);
                    else full = true;
                    if (dirtyRects(dup, (uint)metaSize, meta, out req) >= 0)
                        for (int i = 0; i < (int)req / 16; i++) AddRect(meta, i * 16);
                    else full = true;
                }
                if (!full && Rects.Count == 0) return 0;
                long area = 0;
                foreach (Rectangle r in Rects) area += (long)r.Width * r.Height;
                if (Rects.Count > 48 || area * 2 > (long)w * h) full = true;
                if (full) { Rects.Clear(); Rects.Add(new Rectangle(0, 0, w, h)); }
                needFull = false;
                HasImage = true;

                hr = qi(res, ref Com.IID_ID3D11Texture2D, out tex);
                if (hr < 0) return -2;
                if (full) copyRes(context, staging, tex);
                else
                {
                    foreach (Rectangle r in Rects)
                    {
                        int[] b = { r.Left, r.Top, 0, r.Right, r.Bottom, 1 };
                        Marshal.Copy(b, 0, box, 6);
                        copyRegion(context, staging, 0, (uint)r.Left, (uint)r.Top, 0, tex, 0, box);
                    }
                }
                hr = map(context, staging, 0, 1 /*READ*/, 0, mapped);
                if (hr < 0) return -2;
                try
                {
                    IntPtr data = Marshal.ReadIntPtr(mapped, 0);
                    int pitch = Marshal.ReadInt32(mapped, IntPtr.Size);
                    foreach (Rectangle r in Rects)
                    {
                        UIntPtr len = new UIntPtr((uint)(r.Width * 4));
                        for (int y = r.Top; y < r.Bottom; y++)
                            Com.CopyMemory(new IntPtr(dst.ToInt64() + (long)y * dstStride + r.Left * 4),
                                new IntPtr(data.ToInt64() + (long)y * pitch + r.Left * 4), len);
                    }
                }
                finally { unmap(context, staging, 0); }
                return 1;
            }
            finally
            {
                Com.Release(ref tex);
                Com.Release(ref res);
                releaseFrame(dup);
            }
        }

        void AddRect(IntPtr buf, int off)
        {
            int l = Math.Max(0, Marshal.ReadInt32(buf, off)), t = Math.Max(0, Marshal.ReadInt32(buf, off + 4));
            int r = Math.Min(w, Marshal.ReadInt32(buf, off + 8)), b = Math.Min(h, Marshal.ReadInt32(buf, off + 12));
            if (r > l && b > t) Rects.Add(new Rectangle(l, t, r - l, b - t));
        }

        public void Dispose()
        {
            Com.Release(ref staging);
            Com.Release(ref dup);
            Com.Release(ref context);
            Com.Release(ref device);
            if (meta != IntPtr.Zero) { Marshal.FreeHGlobal(meta); meta = IntPtr.Zero; }
        }
    }

    sealed class Capturer : IDisposable
    {
        public readonly int MonX, MonY, MonW, MonH, W, H, Num, Den, TX, TY;
        public const int T = 64;
        IntPtr memDC, dib, oldObj, bits;     // composite (desktop + cursor), full res
        readonly int stride;
        readonly byte[] prev;
        bool hasPrev;
        readonly bool[] cand;
        IntPtr clean = IntPtr.Zero;         // DXGI: desktop without cursor
        IntPtr scaled = IntPtr.Zero;        // downscaled output buffer (W x H)
        int[] xs, xw, ys, yw;
        DxgiSource dx;
        long dxRetryAt, dxCreatedAt = -1;
        int dxFailures;
        public string Mode = "gdi";
        public int CurX = 0xFFFF, CurY = 0xFFFF;
        // cursor state
        IntPtr lastCursor = IntPtr.Zero; int hotX, hotY, curW = 32, curH = 32;
        Rectangle prevCurRect = Rectangle.Empty, curRect = Rectangle.Empty;
        bool curVisible;
        IntPtr curHandle;

        public Capturer(MonitorDesc m, int scalePct)
        {
            MonX = m.X; MonY = m.Y; MonW = m.W; MonH = m.H;
            if (scalePct >= 100) { Num = 1; Den = 1; } else if (scalePct >= 75) { Num = 3; Den = 4; } else { Num = 1; Den = 2; }
            W = Math.Max(16, MonW * Num / Den); H = Math.Max(16, MonH * Num / Den);
            TX = (MonW + T - 1) / T; TY = (MonH + T - 1) / T;
            cand = new bool[TX * TY];
            stride = MonW * 4;
            IntPtr screen = N.GetDC(IntPtr.Zero);
            memDC = N.CreateCompatibleDC(screen);
            N.BITMAPINFOHEADER bi = new N.BITMAPINFOHEADER();
            bi.biSize = Marshal.SizeOf(typeof(N.BITMAPINFOHEADER));
            bi.biWidth = MonW; bi.biHeight = -MonH; bi.biPlanes = 1; bi.biBitCount = 32; bi.biCompression = 0;
            dib = N.CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
            N.ReleaseDC(IntPtr.Zero, screen);
            if (dib == IntPtr.Zero) throw new Exception("CreateDIBSection failed");
            oldObj = N.SelectObject(memDC, dib);
            prev = new byte[stride * MonH];
            if (Den != 1)
            {
                scaled = Marshal.AllocHGlobal(W * H * 4);
                BuildTaps(W, MonW, out xs, out xw);
                BuildTaps(H, MonH, out ys, out yw);
            }
            int hr;
            dx = DxgiSource.TryCreate(m, out hr);
            if (dx != null) { Mode = "dxgi"; clean = Marshal.AllocHGlobal(stride * MonH); }
            else { dxFailures++; Mode = "gdi (dxgi 0x" + hr.ToString("X8") + ")"; }
        }

        // Two-tap area filter for 1/1, 3/4 and 1/2 (weights in quarters).
        void BuildTaps(int outN, int inN, out int[] s0, out int[] w0)
        {
            s0 = new int[outN]; w0 = new int[outN];
            for (int o = 0; o < outN; o++)
            {
                int k = o / Num, p = o % Num;
                if (Num == 3) { s0[o] = 4 * k + p; w0[o] = 3 - p; }   // (3,1) (2,2) (1,3)
                else { s0[o] = Den * k; w0[o] = Den == 2 ? 2 : 4; }
                if (s0[o] > inN - 1) s0[o] = inN - 1;
            }
        }

        void MarkRect(Rectangle r)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            int x0 = Math.Max(0, r.Left) / T, y0 = Math.Max(0, r.Top) / T;
            int x1 = Math.Min(MonW - 1, r.Right - 1) / T, y1 = Math.Min(MonH - 1, r.Bottom - 1) / T;
            for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) cand[y * TX + x] = true;
        }

        bool UpdateCursor()
        {
            N.CURSORINFO ci = new N.CURSORINFO();
            ci.cbSize = Marshal.SizeOf(typeof(N.CURSORINFO));
            bool vis = false; Rectangle rect = Rectangle.Empty; IntPtr h = IntPtr.Zero;
            int cx = 0xFFFF, cy = 0xFFFF;
            if (N.GetCursorInfo(ref ci))
            {
                int x = ci.pt.x - MonX, y = ci.pt.y - MonY;
                if (x >= 0 && y >= 0 && x < MonW && y < MonH)
                {
                    cx = Math.Min(W - 1, x * Num / Den); cy = Math.Min(H - 1, y * Num / Den);
                    if ((ci.flags & 1) != 0 && ci.hCursor != IntPtr.Zero)
                    {
                        h = ci.hCursor;
                        if (h != lastCursor)
                        {
                            lastCursor = h; hotX = 0; hotY = 0; curW = 32; curH = 32;
                            N.ICONINFO ii;
                            if (N.GetIconInfo(h, out ii))
                            {
                                hotX = ii.xHotspot; hotY = ii.yHotspot;
                                N.BITMAP bm = new N.BITMAP();
                                if (ii.hbmColor != IntPtr.Zero && N.GetObject(ii.hbmColor, Marshal.SizeOf(typeof(N.BITMAP)), ref bm) != 0) { curW = bm.bmWidth; curH = bm.bmHeight; }
                                else if (ii.hbmMask != IntPtr.Zero && N.GetObject(ii.hbmMask, Marshal.SizeOf(typeof(N.BITMAP)), ref bm) != 0) { curW = bm.bmWidth; curH = bm.bmHeight / 2; }
                                if (ii.hbmMask != IntPtr.Zero) N.DeleteObject(ii.hbmMask);
                                if (ii.hbmColor != IntPtr.Zero) N.DeleteObject(ii.hbmColor);
                            }
                        }
                        vis = true;
                        rect = new Rectangle(x - hotX, y - hotY, curW, curH);
                    }
                }
            }
            CurX = cx; CurY = cy;
            bool changed = vis != curVisible || rect != curRect || h != curHandle;
            prevCurRect = curVisible ? curRect : Rectangle.Empty;
            curVisible = vis; curRect = rect; curHandle = h;
            return changed;
        }

        /// <summary>1 = something to diff, 0 = nothing new, -1 = capture blocked (lock screen / UAC).</summary>
        public int Grab(int timeoutMs, bool full, long nowMs)
        {
            Array.Clear(cand, 0, cand.Length);
            if (dx == null && dxFailures > 0 && dxFailures < 4 && nowMs >= dxRetryAt)
            {
                int hr;
                dx = DxgiSource.TryCreate(new MonitorDesc { X = MonX, Y = MonY, W = MonW, H = MonH }, out hr);
                if (dx != null) { Mode = "dxgi"; dxFailures = 0; dxCreatedAt = nowMs; if (clean == IntPtr.Zero) clean = Marshal.AllocHGlobal(stride * MonH); return 0; }
                else
                {
                    if (hr == Com.E_ACCESSDENIED) { dxRetryAt = nowMs + 1000; return -1; } // secure desktop
                    dxFailures++; dxRetryAt = nowMs + 10000;
                }
            }
            if (dx != null)
            {
                if (dxCreatedAt < 0) dxCreatedAt = nowMs;
                int r = dx.Acquire(dx.HasImage ? timeoutMs : 50, clean, stride);
                if (r == -2)
                {
                    dx.Dispose(); dx = null; dxFailures = 1; dxRetryAt = nowMs + 200; dxCreatedAt = -1;
                    return 0;
                }
                if (!dx.HasImage)
                {
                    // DXGI only delivers an image when something is presented: seed once via GDI.
                    if (nowMs - dxCreatedAt < 400) return 0;
                    IntPtr scr = N.GetDC(IntPtr.Zero);
                    bool okSeed = N.BitBlt(memDC, 0, 0, MonW, MonH, scr, MonX, MonY, N.SRCCOPY | N.CAPTUREBLT);
                    N.ReleaseDC(IntPtr.Zero, scr);
                    if (!okSeed) return -1;
                    N.GdiFlush();
                    Com.CopyMemory(clean, bits, new UIntPtr((uint)(stride * MonH)));
                    dx.HasImage = true;
                    full = true;
                }
                foreach (Rectangle rc in dx.Rects) MarkRect(rc);
                bool curChanged = UpdateCursor();
                if (r == 0 && !curChanged && !full) return 0;
                if (full) for (int i = 0; i < cand.Length; i++) cand[i] = true;
                MarkRect(prevCurRect);
                if (curVisible) MarkRect(curRect);
                // Restore candidate tiles from the clean desktop, then draw the cursor on top.
                for (int j = 0; j < TY; j++)
                {
                    int y0 = j * T, y1 = Math.Min(MonH, y0 + T);
                    for (int i = 0; i < TX; i++)
                    {
                        if (!cand[j * TX + i]) continue;
                        int x0 = i * T, bw = (Math.Min(MonW, x0 + T) - x0) * 4;
                        for (int y = y0; y < y1; y++)
                        {
                            long off = (long)y * stride + x0 * 4;
                            Com.CopyMemory(new IntPtr(bits.ToInt64() + off), new IntPtr(clean.ToInt64() + off), new UIntPtr((uint)bw));
                        }
                    }
                }
                DrawCursor();
                N.GdiFlush();
                return 1;
            }
            // GDI fallback: full BitBlt every time.
            IntPtr screen = N.GetDC(IntPtr.Zero);
            bool ok = N.BitBlt(memDC, 0, 0, MonW, MonH, screen, MonX, MonY, N.SRCCOPY | N.CAPTUREBLT);
            N.ReleaseDC(IntPtr.Zero, screen);
            if (!ok) return -1;
            UpdateCursor();
            DrawCursor();
            N.GdiFlush();
            for (int i = 0; i < cand.Length; i++) cand[i] = true;
            return 1;
        }

        void DrawCursor()
        {
            if (!curVisible || curHandle == IntPtr.Zero) return;
            N.DrawIconEx(memDC, curRect.X, curRect.Y, curHandle, 0, 0, 0, IntPtr.Zero, 3);
        }

        /// <summary>Changed tile-aligned regions (full-res px) among candidate tiles; updates the reference copy.</summary>
        public unsafe List<Rectangle> Diff(bool full)
        {
            bool[] dirty = new bool[TX * TY];
            int dirtyCount = 0;
            byte* cur = (byte*)bits.ToPointer();
            fixed (byte* p = prev)
            {
                for (int j = 0; j < TY; j++)
                {
                    int y0 = j * T, y1 = Math.Min(MonH, y0 + T);
                    for (int i = 0; i < TX; i++)
                    {
                        if (!cand[j * TX + i] && !full && hasPrev) continue;
                        int x0 = i * T, x1 = Math.Min(MonW, x0 + T);
                        int n = ((x1 - x0) * 4) >> 3;
                        bool d = full || !hasPrev;
                        for (int y = y0; y < y1 && !d; y++)
                        {
                            long off = (long)y * stride + x0 * 4;
                            ulong* a = (ulong*)(cur + off); ulong* b = (ulong*)(p + off);
                            for (int k = 0; k < n; k++) { if (a[k] != b[k]) { d = true; break; } }
                        }
                        if (!d) continue;
                        dirty[j * TX + i] = true; dirtyCount++;
                        for (int y = y0; y < y1; y++)
                        {
                            long off = (long)y * stride + x0 * 4;
                            ulong* a = (ulong*)(cur + off); ulong* b = (ulong*)(p + off);
                            for (int k = 0; k < n; k++) b[k] = a[k];
                        }
                    }
                }
            }
            hasPrev = true;
            List<Rectangle> rects = new List<Rectangle>();
            if (dirtyCount == 0) return rects;
            if (dirtyCount * 10 >= TX * TY * 6) { rects.Add(new Rectangle(0, 0, MonW, MonH)); return rects; }
            Dictionary<long, Rectangle> open = new Dictionary<long, Rectangle>();
            for (int j = 0; j <= TY; j++)
            {
                Dictionary<long, Rectangle> next = new Dictionary<long, Rectangle>();
                if (j < TY)
                {
                    int i = 0;
                    while (i < TX)
                    {
                        if (!dirty[j * TX + i]) { i++; continue; }
                        int s0 = i;
                        while (i < TX && dirty[j * TX + i]) i++;
                        long key = ((long)s0 << 32) | (uint)i;
                        Rectangle r;
                        if (open.TryGetValue(key, out r)) { r.Height += 1; open.Remove(key); }
                        else r = new Rectangle(s0, j, i - s0, 1);
                        next[key] = r;
                    }
                }
                foreach (Rectangle r in open.Values)
                {
                    int x0 = r.X * T, y0 = r.Y * T;
                    rects.Add(new Rectangle(x0, y0, Math.Min(MonW, (r.X + r.Width) * T) - x0, Math.Min(MonH, (r.Y + r.Height) * T) - y0));
                }
                open = next;
            }
            return rects;
        }

        /// <summary>Full-res rect -> output (scaled) rect.</summary>
        public Rectangle OutRect(Rectangle r)
        {
            if (Den == 1) return r;
            int x0 = r.Left * Num / Den, y0 = r.Top * Num / Den;
            int x1 = r.Right >= MonW ? W : r.Right * Num / Den, y1 = r.Bottom >= MonH ? H : r.Bottom * Num / Den;
            return new Rectangle(x0, y0, Math.Max(1, x1 - x0), Math.Max(1, y1 - y0));
        }

        unsafe void Downscale(Rectangle o)
        {
            byte* src = (byte*)bits.ToPointer();
            byte* dst = (byte*)scaled.ToPointer();
            int maxX = MonW - 1, maxY = MonH - 1;
            for (int oy = o.Top; oy < o.Bottom; oy++)
            {
                int sy0 = ys[oy], sy1 = Math.Min(maxY, sy0 + 1), wy0 = yw[oy], wy1 = 4 - wy0;
                byte* r0 = src + (long)sy0 * stride, r1 = src + (long)sy1 * stride;
                uint* d = (uint*)(dst + (long)oy * W * 4);
                for (int ox = o.Left; ox < o.Right; ox++)
                {
                    int sx0 = xs[ox], sx1 = Math.Min(maxX, sx0 + 1), wx0 = xw[ox], wx1 = 4 - wx0;
                    byte* a = r0 + sx0 * 4; byte* b = r0 + sx1 * 4; byte* c = r1 + sx0 * 4; byte* e = r1 + sx1 * 4;
                    int w00 = wx0 * wy0, w01 = wx1 * wy0, w10 = wx0 * wy1, w11 = wx1 * wy1;
                    uint bl = (uint)((a[0] * w00 + b[0] * w01 + c[0] * w10 + e[0] * w11 + 8) >> 4);
                    uint gr = (uint)((a[1] * w00 + b[1] * w01 + c[1] * w10 + e[1] * w11 + 8) >> 4);
                    uint rd = (uint)((a[2] * w00 + b[2] * w01 + c[2] * w10 + e[2] * w11 + 8) >> 4);
                    d[ox] = 0xFF000000u | (rd << 16) | (gr << 8) | bl;
                }
            }
        }

        /// <summary>Encode a full-res rect (scaled if needed). Returns the output rect via o.</summary>
        public byte[] Jpeg(Rectangle r, ImageCodecInfo codec, EncoderParameters ep, out Rectangle o)
        {
            o = OutRect(r);
            IntPtr basePtr; int st;
            if (Den == 1) { basePtr = bits; st = stride; }
            else { Downscale(o); basePtr = scaled; st = W * 4; }
            IntPtr p = new IntPtr(basePtr.ToInt64() + (long)o.Y * st + o.X * 4);
            using (Bitmap bmp = new Bitmap(o.Width, o.Height, st, PixelFormat.Format32bppRgb, p))
            using (MemoryStream ms = new MemoryStream())
            {
                bmp.Save(ms, codec, ep);
                return ms.ToArray();
            }
        }

        public void Dispose()
        {
            if (dx != null) { dx.Dispose(); dx = null; }
            if (memDC != IntPtr.Zero) { N.SelectObject(memDC, oldObj); N.DeleteDC(memDC); memDC = IntPtr.Zero; }
            if (dib != IntPtr.Zero) { N.DeleteObject(dib); dib = IntPtr.Zero; }
            if (clean != IntPtr.Zero) { Marshal.FreeHGlobal(clean); clean = IntPtr.Zero; }
            if (scaled != IntPtr.Zero) { Marshal.FreeHGlobal(scaled); scaled = IntPtr.Zero; }
        }
    }

    // Click-through, topmost, excluded-from-capture window base.
    class OverlayForm : Form
    {
        public OverlayForm()
        {
            FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true;
            StartPosition = FormStartPosition.Manual; AutoScaleMode = AutoScaleMode.None;
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                // TOOLWINDOW | TRANSPARENT | LAYERED | NOACTIVATE | TOPMOST
                cp.ExStyle |= 0x80 | 0x20 | 0x80000 | 0x08000000 | 0x8;
                return cp;
            }
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { N.SetWindowDisplayAffinity(Handle, 0x11); } catch { } // WDA_EXCLUDEFROMCAPTURE
        }
    }

    class Indicator : ApplicationContext
    {
        readonly OverlayForm badge;
        readonly Label label;
        readonly List<OverlayForm> borders = new List<OverlayForm>();
        readonly string user; readonly int slot;
        bool viewOnly;
        MonitorDesc mon;

        public Indicator(MonitorDesc m, string user, int slot, bool viewOnly)
        {
            this.user = user; this.slot = slot; this.viewOnly = viewOnly; mon = m;
            badge = new OverlayForm();
            badge.BackColor = Color.FromArgb(185, 28, 28);
            badge.Opacity = 0.9;
            label = new Label();
            label.AutoSize = false; label.Dock = DockStyle.Fill; label.ForeColor = Color.White;
            label.TextAlign = ContentAlignment.MiddleCenter;
            label.Font = new Font("Segoe UI", 10f, FontStyle.Bold, GraphicsUnit.Point);
            badge.Controls.Add(label);
            for (int i = 0; i < 4; i++)
            {
                OverlayForm f = new OverlayForm();
                f.BackColor = Color.FromArgb(220, 38, 38); f.Opacity = 0.85;
                borders.Add(f);
            }
            Layout();
            badge.Show();
            foreach (OverlayForm f in borders) f.Show();
            System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
            t.Interval = 3000;
            t.Tick += delegate { Reassert(); };
            t.Start();
        }

        public Control Invoker { get { return badge; } }

        void Layout()
        {
            label.Text = (viewOnly ? "● Remote aktif (lihat saja) — " : "● Remote session aktif — ") + user;
            Size ts = TextRenderer.MeasureText(label.Text, label.Font);
            int bw = ts.Width + 28, bh = ts.Height + 10;
            badge.Bounds = new Rectangle(mon.X + (mon.W - bw) / 2, mon.Y + 4 + slot * (bh + 4), bw, bh);
            int th = 3;
            borders[0].Bounds = new Rectangle(mon.X, mon.Y, mon.W, th);
            borders[1].Bounds = new Rectangle(mon.X, mon.Y + mon.H - th, mon.W, th);
            borders[2].Bounds = new Rectangle(mon.X, mon.Y, th, mon.H);
            borders[3].Bounds = new Rectangle(mon.X + mon.W - th, mon.Y, th, mon.H);
        }

        void Reassert()
        {
            IntPtr top = new IntPtr(-1);
            // SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_SHOWWINDOW
            N.SetWindowPos(badge.Handle, top, 0, 0, 0, 0, 0x2 | 0x1 | 0x10 | 0x40);
            foreach (OverlayForm f in borders) N.SetWindowPos(f.Handle, top, 0, 0, 0, 0, 0x2 | 0x1 | 0x10 | 0x40);
        }

        public void Update(MonitorDesc m, bool vo)
        {
            mon = m; viewOnly = vo; Layout(); Reassert();
        }
    }

    static class Program
    {
        static Stream stdout;
        static readonly object outLock = new object();
        static readonly object creditLock = new object();
        static int credits = 2;
        static readonly AutoResetEvent wake = new AutoResetEvent(false);
        static volatile bool running = true;
        static volatile int quality = 60, fps = 15, scalePct = 100, monitorIndex = 0;
        static volatile bool cfgDirty = true, forceFull = true, viewOnly;
        static long lastInputTick = -100000;
        static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
        static string user = "remote";
        static int slot;
        static Indicator indicator;
        static readonly ManualResetEvent uiReady = new ManualResetEvent(false);
        static readonly HashSet<ushort> keysDown = new HashSet<ushort>();
        static readonly HashSet<int> buttonsDown = new HashSet<int>();
        static List<MonitorDesc> monitors = new List<MonitorDesc>();
        static MonitorDesc curMon;
        static readonly object inputLock = new object();

        static int Main(string[] args)
        {
            try { if (N.SetProcessDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) N.SetProcessDPIAware(); }
            catch { try { N.SetProcessDPIAware(); } catch { } }

            for (int i = 0; i + 1 < args.Length; i += 2)
            {
                if (args[i] == "--user") user = args[i + 1];
                else if (args[i] == "--slot") int.TryParse(args[i + 1], out slot);
                else if (args[i] == "--viewonly") viewOnly = args[i + 1] == "1";
                else if (args[i] == "--cfg")
                {
                    string[] c = args[i + 1].Split(',');
                    if (c.Length == 3) { quality = Clamp(ParseInt(c[0], 60), 10, 95); fps = Clamp(ParseInt(c[1], 15), 1, 30); scalePct = Clamp(ParseInt(c[2], 100), 25, 100); }
                }
            }
            stdout = Console.OpenStandardOutput();
            monitors = EnumMonitors();
            curMon = monitors[0];

            Thread ui = new Thread(UiThread);
            ui.SetApartmentState(ApartmentState.STA);
            ui.IsBackground = true;
            ui.Start();
            uiReady.WaitOne(5000);

            Thread input = new Thread(StdinThread);
            input.IsBackground = true;
            input.Start();

            try { CaptureLoop(); }
            catch (Exception ex) { Log("fatal: " + ex.Message); }
            Shutdown();
            return 0;
        }

        static int ParseInt(string s, int d) { int v; return int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out v) ? v : d; }
        static int Clamp(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }

        static void UiThread()
        {
            try
            {
                Application.EnableVisualStyles();
                indicator = new Indicator(curMon, user, slot, viewOnly);
                uiReady.Set();
                Application.Run(indicator);
            }
            catch (Exception ex) { Log("indicator: " + ex.Message); uiReady.Set(); }
        }

        static void OnUi(MethodInvoker fn)
        {
            Indicator ind = indicator;
            if (ind == null) { Thread t = new Thread(delegate () { try { fn(); } catch { } }); t.SetApartmentState(ApartmentState.STA); t.Start(); t.Join(5000); return; }
            try { ind.Invoker.Invoke(fn); } catch (Exception ex) { Log("ui: " + ex.Message); }
        }

        static List<MonitorDesc> EnumMonitors()
        {
            List<MonitorDesc> list = new List<MonitorDesc>();
            N.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr h, IntPtr dc, ref N.RECT rc, IntPtr d)
            {
                N.MONITORINFO mi = new N.MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(N.MONITORINFO));
                if (N.GetMonitorInfo(h, ref mi))
                {
                    MonitorDesc m = new MonitorDesc();
                    m.X = mi.rcMonitor.left; m.Y = mi.rcMonitor.top;
                    m.W = mi.rcMonitor.right - mi.rcMonitor.left; m.H = mi.rcMonitor.bottom - mi.rcMonitor.top;
                    m.Primary = (mi.dwFlags & 1) != 0;
                    list.Add(m);
                }
                return true;
            }, IntPtr.Zero);
            list.Sort(delegate (MonitorDesc a, MonitorDesc b)
            {
                if (a.Primary != b.Primary) return a.Primary ? -1 : 1;
                return a.X != b.X ? a.X.CompareTo(b.X) : a.Y.CompareTo(b.Y);
            });
            if (list.Count == 0)
            {
                MonitorDesc m = new MonitorDesc();
                m.W = N.GetSystemMetrics(0); m.H = N.GetSystemMetrics(1); m.Primary = true;
                list.Add(m);
            }
            return list;
        }

        static bool SameMonitors(List<MonitorDesc> a, List<MonitorDesc> b)
        {
            if (a.Count != b.Count) return false;
            for (int i = 0; i < a.Count; i++)
                if (a[i].X != b[i].X || a[i].Y != b[i].Y || a[i].W != b[i].W || a[i].H != b[i].H) return false;
            return true;
        }

        // ---------------- output ----------------
        static void Send(byte type, byte[] payload)
        {
            lock (outLock)
            {
                try
                {
                    byte[] hdr = new byte[5];
                    hdr[0] = type;
                    BitConverter.GetBytes(payload.Length).CopyTo(hdr, 1);
                    stdout.Write(hdr, 0, 5);
                    stdout.Write(payload, 0, payload.Length);
                    stdout.Flush();
                }
                catch { running = false; Environment.Exit(0); }
            }
        }
        static void Log(string s) { try { Send(4, Encoding.UTF8.GetBytes(s)); } catch { } }

        static void SendInfo(Capturer c)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("{\"w\":").Append(c.MonW).Append(",\"h\":").Append(c.MonH)
              .Append(",\"sw\":").Append(c.W).Append(",\"sh\":").Append(c.H)
              .Append(",\"scale\":").Append(c.Den == 1 ? 100 : c.Num * 100 / c.Den).Append(",\"mode\":\"").Append(c.Mode).Append('"').Append(",\"monitor\":").Append(monitorIndex)
              .Append(",\"monitors\":[");
            for (int i = 0; i < monitors.Count; i++)
            {
                MonitorDesc m = monitors[i];
                if (i > 0) sb.Append(',');
                sb.Append("{\"x\":").Append(m.X).Append(",\"y\":").Append(m.Y).Append(",\"w\":").Append(m.W)
                  .Append(",\"h\":").Append(m.H).Append(",\"primary\":").Append(m.Primary ? "true" : "false").Append('}');
            }
            sb.Append("]}");
            Send(1, Encoding.UTF8.GetBytes(sb.ToString()));
        }

        // ---------------- capture loop ----------------
        static void CaptureLoop()
        {
            ImageCodecInfo jpeg = null;
            foreach (ImageCodecInfo ci in ImageCodecInfo.GetImageEncoders()) if (ci.MimeType == "image/jpeg") jpeg = ci;
            Capturer cap = null;
            uint seq = 0;
            int appliedQ = -1;
            EncoderParameters ep = new EncoderParameters(1);
            long lastChange = 0, lastMonCheck = 0, lastGrab = -1000;
            bool blocked = false;
            string lastMode = null;

            while (running)
            {
                long now = clock.ElapsedMilliseconds;
                if (now - lastMonCheck > 3000)
                {
                    lastMonCheck = now;
                    List<MonitorDesc> ms = EnumMonitors();
                    if (!SameMonitors(ms, monitors)) { monitors = ms; cfgDirty = true; }
                }
                if (cfgDirty || cap == null)
                {
                    cfgDirty = false;
                    int mi = Clamp(monitorIndex, 0, monitors.Count - 1);
                    monitorIndex = mi;
                    curMon = monitors[mi];
                    if (cap != null) cap.Dispose();
                    cap = new Capturer(curMon, scalePct);
                    SendInfo(cap); lastMode = cap.Mode;
                    forceFull = true;
                    if (indicator != null) { MonitorDesc m = curMon; bool vo = viewOnly; OnUi(delegate { indicator.Update(m, vo); }); }
                }
                if (appliedQ != quality)
                {
                    appliedQ = quality;
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)appliedQ);
                }

                bool haveCredit;
                lock (creditLock) haveCredit = credits > 0;
                if (!haveCredit) { wake.WaitOne(100); continue; }

                // Pacing. DXGI blocks until something changes; GDI polls (8 fps when idle).
                bool dxgi = cap.Mode == "dxgi";
                bool active = dxgi || now - lastChange < 2000 || now - Interlocked.Read(ref lastInputTick) < 2000;
                int interval = active ? 1000 / Math.Max(1, fps) : Math.Max(1000 / Math.Max(1, fps), 125);
                long wait = lastGrab + interval - now;
                if (wait > 0) { wake.WaitOne((int)wait); continue; }
                lastGrab = clock.ElapsedMilliseconds;

                bool full = forceFull; forceFull = false;
                int g = cap.Grab(100, full, lastGrab);
                if (g < 0)
                {
                    if (!blocked) { blocked = true; Send(3, Encoding.UTF8.GetBytes("blocked")); }
                    forceFull = true;
                    wake.WaitOne(1000);
                    continue;
                }
                if (blocked) { blocked = false; Send(3, Encoding.UTF8.GetBytes("ok")); }
                if (cap.Mode != lastMode) { lastMode = cap.Mode; SendInfo(cap); }
                if (g == 0) { if (full) forceFull = true; continue; }

                List<Rectangle> rects = cap.Diff(full);
                if (rects.Count == 0) continue;
                lastChange = clock.ElapsedMilliseconds;

                List<byte[]> blobs = new List<byte[]>(rects.Count);
                List<Rectangle> outs = new List<Rectangle>(rects.Count);
                int total = 11;
                foreach (Rectangle r in rects) { Rectangle o; byte[] b = cap.Jpeg(r, jpeg, ep, out o); blobs.Add(b); outs.Add(o); total += 12 + b.Length; }
                byte[] payload = new byte[total];
                seq++;
                int o2 = 0;
                PutU32(payload, ref o2, seq);
                PutU16(payload, ref o2, rects.Count);
                PutU16(payload, ref o2, cap.CurX);
                PutU16(payload, ref o2, cap.CurY);
                payload[o2++] = 0; // reserved / flags
                for (int i = 0; i < outs.Count; i++)
                {
                    Rectangle r = outs[i];
                    PutU16(payload, ref o2, r.X); PutU16(payload, ref o2, r.Y); PutU16(payload, ref o2, r.Width); PutU16(payload, ref o2, r.Height);
                    PutU32(payload, ref o2, (uint)blobs[i].Length);
                    Buffer.BlockCopy(blobs[i], 0, payload, o2, blobs[i].Length); o2 += blobs[i].Length;
                }
                lock (creditLock) credits--;
                Send(2, payload);
            }
            if (cap != null) cap.Dispose();
        }

        static void PutU16(byte[] b, ref int o, int v) { b[o++] = (byte)(v & 0xFF); b[o++] = (byte)((v >> 8) & 0xFF); }
        static void PutU32(byte[] b, ref int o, uint v) { b[o++] = (byte)v; b[o++] = (byte)(v >> 8); b[o++] = (byte)(v >> 16); b[o++] = (byte)(v >> 24); }

        // ---------------- input ----------------
        static void StdinThread()
        {
            StreamReader r = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string line;
            try
            {
                while ((line = r.ReadLine()) != null)
                {
                    try { Handle(line); } catch (Exception ex) { Log("cmd error: " + ex.Message); }
                }
            }
            catch { }
            Shutdown();
        }

        static double ParseD(string s) { double v; return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0; }

        static void Handle(string line)
        {
            line = line.Trim();
            if (line.Length == 0) return;
            string[] p = line.Split(' ');
            string cmd = p[0];
            switch (cmd)
            {
                case "ack":
                    lock (creditLock) { if (credits < 2) credits++; }
                    wake.Set();
                    return;
                case "refresh": forceFull = true; lock (creditLock) { if (credits < 1) credits = 1; } wake.Set(); return;
                case "cfg":
                    if (p.Length >= 4)
                    {
                        quality = Clamp(ParseInt(p[1], 60), 10, 95);
                        fps = Clamp(ParseInt(p[2], 15), 1, 30);
                        int sc = Clamp(ParseInt(p[3], 100), 25, 100);
                        if (sc != scalePct) { scalePct = sc; cfgDirty = true; }
                        wake.Set();
                    }
                    return;
                case "monitor":
                    if (p.Length >= 2) { monitorIndex = Math.Max(0, ParseInt(p[1], 0)); cfgDirty = true; wake.Set(); }
                    return;
                case "indicator":
                    if (p.Length >= 2) { viewOnly = p[1] == "1"; MonitorDesc m = curMon; bool vo = viewOnly; if (indicator != null) OnUi(delegate { indicator.Update(m, vo); }); }
                    return;
                case "clipget":
                    {
                        string text = "";
                        OnUi(delegate { try { if (Clipboard.ContainsText()) text = Clipboard.GetText(); } catch { } });
                        Send(5, Encoding.UTF8.GetBytes(text ?? ""));
                        return;
                    }
                case "clipset":
                    {
                        string text = p.Length >= 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(p[1])) : "";
                        OnUi(delegate
                        {
                            try { if (text.Length == 0) Clipboard.Clear(); else Clipboard.SetDataObject(text, true, 10, 100); }
                            catch (Exception ex) { Log("clipset: " + ex.Message); }
                        });
                        return;
                    }
                case "lock": N.LockWorkStation(); return;
            }

            Interlocked.Exchange(ref lastInputTick, clock.ElapsedMilliseconds);
            wake.Set();
            lock (inputLock)
            {
                switch (cmd)
                {
                    case "mm": if (p.Length >= 3) MoveTo(ParseD(p[1]), ParseD(p[2])); break;
                    case "md": if (p.Length >= 2) Button(ParseInt(p[1], 0), true); break;
                    case "mu": if (p.Length >= 2) Button(ParseInt(p[1], 0), false); break;
                    case "wh": if (p.Length >= 3) Wheel(ParseInt(p[1], 0), ParseInt(p[2], 0)); break;
                    case "kd": if (p.Length >= 2) Key((ushort)Clamp(ParseInt(p[1], 0), 1, 254), true); break;
                    case "ku": if (p.Length >= 2) Key((ushort)Clamp(ParseInt(p[1], 0), 1, 254), false); break;
                    case "combo":
                        if (p.Length >= 2)
                        {
                            List<ushort> vks = new List<ushort>();
                            foreach (string s in p[1].Split(',')) { int v = ParseInt(s, 0); if (v > 0 && v < 255) vks.Add((ushort)v); }
                            foreach (ushort vk in vks) Key(vk, true);
                            for (int i = vks.Count - 1; i >= 0; i--) Key(vks[i], false);
                        }
                        break;
                    case "text": if (p.Length >= 2) Text(Encoding.UTF8.GetString(Convert.FromBase64String(p[1]))); break;
                    case "releaseall": ReleaseAll(); break;
                }
            }
        }

        static int inputSize = Marshal.SizeOf(typeof(N.INPUT));

        static void Inject(N.INPUT[] arr)
        {
            if (arr.Length == 0) return;
            uint n = N.SendInput((uint)arr.Length, arr, inputSize);
            if (n != arr.Length) Log("SendInput blocked (" + Marshal.GetLastWin32Error() + ") — jendela tujuan mungkin berjalan sebagai administrator");
        }

        static N.INPUT Mouse(uint flags, int dx, int dy, uint data)
        {
            N.INPUT i = new N.INPUT(); i.type = 0;
            i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data;
            return i;
        }

        static void MoveTo(double nx, double ny)
        {
            MonitorDesc m = curMon;
            nx = Math.Max(0, Math.Min(1, nx)); ny = Math.Max(0, Math.Min(1, ny));
            int px = m.X + (int)Math.Round(nx * (m.W - 1));
            int py = m.Y + (int)Math.Round(ny * (m.H - 1));
            int vx = N.GetSystemMetrics(76), vy = N.GetSystemMetrics(77), vw = N.GetSystemMetrics(78), vh = N.GetSystemMetrics(79);
            if (vw <= 1 || vh <= 1) return;
            int ax = (int)Math.Round((px - vx) * 65535.0 / (vw - 1));
            int ay = (int)Math.Round((py - vy) * 65535.0 / (vh - 1));
            // MOVE | ABSOLUTE | VIRTUALDESK
            Inject(new N.INPUT[] { Mouse(0x0001 | 0x8000 | 0x4000, ax, ay, 0) });
            // UIPI drops injected input aimed at an elevated window WITHOUT any
            // error code, so verify the cursor actually moved and report it.
            N.POINTPX cp;
            // Injection is applied asynchronously, so a single mismatch right after
            // SendInput is normal; only report after 3 consecutive misses.
            if (N.GetPhysicalCursorPos(out cp) && (Math.Abs(cp.x - px) > 3 || Math.Abs(cp.y - py) > 3))
            {
                uipiMisses++;
                long now = clock.ElapsedMilliseconds;
                if (uipiMisses >= 3 && now - lastUipiLog > 3000)
                {
                    lastUipiLog = now;
                    uipiMisses = 0;
                    Log("SendInput blocked (UIPI) — jendela tujuan mungkin berjalan sebagai administrator");
                }
            }
            else uipiMisses = 0;
        }
        static long lastUipiLog = -100000;
        static int uipiMisses = 0;

        static void Button(int b, bool down)
        {
            uint flags; uint data = 0;
            switch (b)
            {
                case 0: flags = down ? 0x0002u : 0x0004u; break;
                case 1: flags = down ? 0x0020u : 0x0040u; break;
                case 2: flags = down ? 0x0008u : 0x0010u; break;
                case 3: flags = down ? 0x0080u : 0x0100u; data = 1; break;
                case 4: flags = down ? 0x0080u : 0x0100u; data = 2; break;
                default: return;
            }
            if (down) buttonsDown.Add(b); else buttonsDown.Remove(b);
            Inject(new N.INPUT[] { Mouse(flags, 0, 0, data) });
        }

        static void Wheel(int dy, int dx)
        {
            List<N.INPUT> l = new List<N.INPUT>();
            if (dy != 0) l.Add(Mouse(0x0800, 0, 0, unchecked((uint)Clamp(dy, -2400, 2400))));
            if (dx != 0) l.Add(Mouse(0x1000, 0, 0, unchecked((uint)Clamp(dx, -2400, 2400))));
            Inject(l.ToArray());
        }

        static bool IsExtended(ushort vk)
        {
            switch (vk)
            {
                case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0x27: case 0x28:
                case 0x2C: case 0x2D: case 0x2E: case 0x5B: case 0x5C: case 0x5D: case 0x6F: case 0x90:
                case 0xA3: case 0xA5:
                    return true;
            }
            return false;
        }

        static N.INPUT KeyInput(ushort vk, bool down)
        {
            N.INPUT i = new N.INPUT(); i.type = 1;
            i.u.ki.wVk = vk;
            i.u.ki.wScan = (ushort)N.MapVirtualKey(vk, 0);
            uint f = 0;
            if (IsExtended(vk)) f |= 0x0001;
            if (!down) f |= 0x0002;
            i.u.ki.dwFlags = f;
            return i;
        }

        static void Key(ushort vk, bool down)
        {
            if (down) keysDown.Add(vk); else keysDown.Remove(vk);
            Inject(new N.INPUT[] { KeyInput(vk, down) });
        }

        static void Text(string s)
        {
            List<N.INPUT> l = new List<N.INPUT>();
            foreach (char c in s)
            {
                if (c == '\r') continue;
                if (c == '\n') { l.Add(KeyInput(0x0D, true)); l.Add(KeyInput(0x0D, false)); continue; }
                if (c == '\t') { l.Add(KeyInput(0x09, true)); l.Add(KeyInput(0x09, false)); continue; }
                N.INPUT d = new N.INPUT(); d.type = 1; d.u.ki.wScan = c; d.u.ki.dwFlags = 0x0004; // UNICODE
                N.INPUT u = d; u.u.ki.dwFlags = 0x0004 | 0x0002;
                l.Add(d); l.Add(u);
                if (l.Count >= 200) { Inject(l.ToArray()); l.Clear(); }
            }
            Inject(l.ToArray());
        }

        static void ReleaseAll()
        {
            List<ushort> ks = new List<ushort>(keysDown);
            foreach (ushort vk in ks) Key(vk, false);
            List<int> bs = new List<int>(buttonsDown);
            foreach (int b in bs) Button(b, false);
        }

        static int shuttingDown;
        static void Shutdown()
        {
            if (Interlocked.Exchange(ref shuttingDown, 1) == 1) return;
            running = false;
            try { lock (inputLock) ReleaseAll(); } catch { }
            Environment.Exit(0);
        }
    }
}
