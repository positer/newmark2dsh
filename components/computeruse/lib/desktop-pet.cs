// Native virtual-mode indicator and read-only viewer. .NET Framework, C# 5.
// No input injection, desktop switching, or code executed on the source desktop.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class PetNative {
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X, Y; public Point(int x, int y) { X=x; Y=y; } }
    [StructLayout(LayoutKind.Sequential)] internal struct Size { public int X, Y; public Size(int x, int y) { X=x; Y=y; } }
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, Pack=1)] internal struct Blend { public byte Operation, Flags, Alpha, Format; }
    [StructLayout(LayoutKind.Sequential)] internal struct BitmapInfo {public uint Size;public int Width,Height;public ushort Planes,Bits;public uint Compression,ImageSize;public int XPels,YPels;public uint Used,Important;}
    [DllImport("gdi32.dll")] internal static extern IntPtr CreateDIBSection(IntPtr dc,ref BitmapInfo info,uint usage,out IntPtr bits,IntPtr section,uint offset);
    [DllImport("winmm.dll")] internal static extern uint timeBeginPeriod(uint period);
    [DllImport("winmm.dll")] internal static extern uint timeEndPeriod(uint period);
    [DllImport("user32.dll")] internal static extern IntPtr MonitorFromWindow(IntPtr window,uint flags);
    [DllImport("dwmapi.dll")] internal static extern int DwmFlush();
    internal delegate bool EnumWindow(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern IntPtr GetWindowDpiAwarenessContext(IntPtr window);
    [DllImport("user32.dll")] internal static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] internal static extern IntPtr GetDC(IntPtr w);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr w, int command);
    [StructLayout(LayoutKind.Sequential)] internal struct LastInput { public uint Size,Tick; }
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInput input);
    internal static long InputIdleMillis(){var input=new LastInput{Size=8};return GetLastInputInfo(ref input)?(long)unchecked((uint)Environment.TickCount-input.Tick):-1L;}
    [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,int length,out int needed);
    internal static bool UserDesktopActive(){IntPtr desktop=OpenInputDesktop(0,false,1);if(desktop==IntPtr.Zero)return false;try{int needed;var name=new StringBuilder(256);return GetUserObjectInformation(desktop,2,name,512,out needed)&&String.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase);}finally{CloseDesktop(desktop);}}
    [DllImport("user32.dll")] internal static extern int ReleaseDC(IntPtr w, IntPtr dc);
    [DllImport("gdi32.dll")] internal static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] internal static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] internal static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] internal static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll", SetLastError=true)] internal static extern bool UpdateLayeredWindow(IntPtr w, IntPtr dest, ref Point p, ref Size size, IntPtr source, ref Point origin, int key, ref Blend blend, int flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] internal static extern IntPtr OpenDesktop(string name, int flags, bool inherit, uint access);
    [DllImport("user32.dll")] internal static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",SetLastError=true)] internal static extern bool EnumDesktopWindows(IntPtr desktop, EnumWindow callback, IntPtr data);
    [DllImport("kernel32.dll")] internal static extern void SetLastError(uint error);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll")] internal static extern bool PrintWindow(IntPtr w, IntPtr dc, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern int GetClassName(IntPtr w, StringBuilder text, int max);
    [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumWindow callback, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern bool SetProp(IntPtr w, string name, IntPtr value);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern IntPtr GetProp(IntPtr w, string name);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern IntPtr RemoveProp(IntPtr w, string name);
    private const string ViewerProperty="Newmark.ComputerUse.ReadOnlyViewer";
    private const string PetProperty="Newmark.ComputerUse.DesktopPet";
    internal static void MarkViewer(IntPtr w) { SetProp(w,ViewerProperty,new IntPtr(1)); }
    internal static void UnmarkViewer(IntPtr w) { RemoveProp(w,ViewerProperty); }
    internal static void MarkPet(IntPtr w) { SetProp(w,PetProperty,new IntPtr(1)); }
    internal static void UnmarkPet(IntPtr w) { RemoveProp(w,PetProperty); }
    internal static bool IsIndicator(IntPtr w) { return GetProp(w,ViewerProperty)!=IntPtr.Zero || GetProp(w,PetProperty)!=IntPtr.Zero; }
    internal static bool AnyViewer() {
        bool found=false;
        EnumWindows(delegate(IntPtr w, IntPtr data) {
            if (IsWindowVisible(w) && GetProp(w,ViewerProperty)!=IntPtr.Zero) { found=true; return false; }
            return true;
        },IntPtr.Zero);
        return found;
    }
    internal static void Raise(IntPtr hwnd) { SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 0x13); }
    internal static object Bounds(Rectangle r) { return new { x=r.X, y=r.Y, width=r.Width, height=r.Height }; }
}

// DXGI waits on the output containing the window, including mixed-refresh monitors.
// No producer queue: callers own at most one ready frame and skip missed vblanks.
internal sealed class PetVBlank : IDisposable {
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct OutputDesc {
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string Name;
        public PetNative.Rect Bounds;public int Attached,Rotation;public IntPtr Monitor;
    }
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid iid,out IntPtr factory);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Enumerate(IntPtr self,uint index,out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Describe(IntPtr self,out OutputDesc value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int WaitBlank(IntPtr self);
    IntPtr output,monitor;WaitBlank wait;DateTime retry;
    internal string Mode="initializing";
    static Delegate Method(IntPtr value,int slot,Type type){return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(value),slot*IntPtr.Size),type);}
    void Bind(IntPtr target){
        Dispose();monitor=target;IntPtr factory=IntPtr.Zero;
        try{var iid=new Guid("770aae78-f26f-4dba-a829-253c83d1b387");if(CreateDXGIFactory1(ref iid,out factory)<0)return;
            var adapters=(Enumerate)Method(factory,12,typeof(Enumerate));
            for(uint a=0;;a++){IntPtr adapter;if(adapters(factory,a,out adapter)<0)break;
                try{var outputs=(Enumerate)Method(adapter,7,typeof(Enumerate));
                    for(uint b=0;;b++){IntPtr item;if(outputs(adapter,b,out item)<0)break;bool keep=false;
                        try{OutputDesc desc;if(((Describe)Method(item,7,typeof(Describe)))(item,out desc)>=0 && desc.Attached!=0 && desc.Monitor==target){output=item;wait=(WaitBlank)Method(item,10,typeof(WaitBlank));keep=true;return;}}
                        finally{if(!keep)Marshal.Release(item);}
                    }
                }finally{Marshal.Release(adapter);}
            }
        }finally{if(factory!=IntPtr.Zero)Marshal.Release(factory);}
    }
    internal void Wait(IntPtr target){
        if(target==IntPtr.Zero)target=PetNative.MonitorFromWindow(IntPtr.Zero,1);
        if(target!=monitor || (output==IntPtr.Zero && DateTime.UtcNow>=retry)){Bind(target);retry=DateTime.UtcNow.AddSeconds(2);}
        if(output!=IntPtr.Zero && wait(output)>=0){Mode="dxgi-output-vblank";return;}
        if(output!=IntPtr.Zero){Dispose();retry=DateTime.UtcNow.AddSeconds(2);}
        var elapsed=Stopwatch.StartNew();int result=PetNative.DwmFlush();Mode=result>=0?"dwm-compositor":"unavailable";
        // Failure/headless fallback only; successful display pacing has no fixed FPS cap.
        if(result<0 || elapsed.Elapsed.TotalMilliseconds<1)Thread.Sleep(1);
    }
    public void Dispose(){if(output!=IntPtr.Zero){Marshal.Release(output);output=IntPtr.Zero;}wait=null;}
}

// A single pending UI callback, paced by the target display rather than a 60 Hz timer.
internal sealed class PetFrameClock : IDisposable {
    private readonly Control owner;private readonly Action frame;
    private Thread worker;private int pending;private volatile bool stopped=true;private IntPtr monitor;
    internal long Frames,Skipped;internal string SyncMode="initializing";
    internal PetFrameClock(Control owner,Action frame){this.owner=owner;this.frame=frame;}
    internal void Start(){if(!stopped)return;stopped=false;monitor=PetNative.MonitorFromWindow(owner.Handle,2);worker=new Thread(Pulse);worker.IsBackground=true;worker.Name="NewMate display sync";worker.Start();}
    private void Pulse(){using(var sync=new PetVBlank())while(!stopped){
        try{sync.Wait(monitor);SyncMode=sync.Mode;}catch(Exception){SyncMode="unavailable";Thread.Sleep(1);}
        if(stopped)break;if(Interlocked.CompareExchange(ref pending,1,0)!=0){Interlocked.Increment(ref Skipped);continue;}
        try{owner.BeginInvoke(new Action(delegate{try{if(!stopped&&!owner.IsDisposed){monitor=PetNative.MonitorFromWindow(owner.Handle,2);frame();Frames++;}}finally{Interlocked.Exchange(ref pending,0);}}));}
        catch(InvalidOperationException){Interlocked.Exchange(ref pending,0);}
    }
    }
    internal void Stop(){stopped=true;if(worker!=null){worker.Join(100);worker=null;}}
    public void Dispose(){Stop();}
}
// Reuse the memory DC, premultiplied DIB and Graphics until the canvas dimensions change.
internal sealed class PetSurface : IDisposable {
    internal readonly Bitmap Bitmap;internal readonly Graphics Graphics;internal readonly IntPtr DC;
    private IntPtr dib,old;
    internal PetSurface(int width,int height){
        DC=PetNative.CreateCompatibleDC(IntPtr.Zero);var info=new PetNative.BitmapInfo{Size=40,Width=width,Height=-height,Planes=1,Bits=32};IntPtr bits;
        dib=PetNative.CreateDIBSection(DC,ref info,0,out bits,IntPtr.Zero,0);
        if(dib==IntPtr.Zero){PetNative.DeleteDC(DC);throw new InvalidOperationException("Cannot allocate NewMate surface");}
        old=PetNative.SelectObject(DC,dib);Bitmap=new Bitmap(width,height,width*4,PixelFormat.Format32bppPArgb,bits);Graphics=Graphics.FromImage(Bitmap);
        Graphics.InterpolationMode=InterpolationMode.HighQualityBilinear;Graphics.PixelOffsetMode=PixelOffsetMode.HighQuality;
    }
    public void Dispose(){Graphics.Dispose();Bitmap.Dispose();PetNative.SelectObject(DC,old);PetNative.DeleteObject(dib);PetNative.DeleteDC(DC);}
}

internal sealed class PetConfig {
    public int ownerPid { get; set; }
    public string desktop { get; set; }
    public string asset { get; set; }
    public string directory { get; set; }
    public string settingsPath { get; set; }
    public string menuThemePath { get; set; }
    public string menuShellPath { get; set; }
    public string menuCachePath { get; set; }
    public string dshExe { get; set; }
}

internal static class PetFiles {
    internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength=12*1024*1024 };
    internal static void Write(string path, string value) {
        string temp = path + ".tmp";
        File.WriteAllText(temp, value);
        if (File.Exists(path)) File.Replace(temp, path, null); else File.Move(temp, path);
    }
    internal static void WriteJson(string path, object value) { Write(path, Json.Serialize(value)); }
    internal static bool Alive(int pid, long identity) {
        try { using (Process p=Process.GetProcessById(pid)) return !p.HasExited && p.StartTime.ToUniversalTime().Ticks == identity; }
        catch { return false; }
    }
    internal static long Identity(int pid) { using (Process p=Process.GetProcessById(pid)) return p.StartTime.ToUniversalTime().Ticks; }
}

// PrintWindow may hang in another application's renderer. Only this disposable
// process ever calls it; a watchdog still runs when the capture thread is stuck.
internal static class DesktopCapture {
    internal static void Run(PetConfig config, int parentPid) {
        long identity=PetFiles.Identity(parentPid);
        using (var watchdog=new System.Threading.Timer(delegate {
            if (!PetFiles.Alive(parentPid,identity)) Environment.Exit(0);
        }, null, 0, 500)) {
            using(var sync=new PetVBlank())while (PetFiles.Alive(parentPid,identity)) {
                try { Capture(config, parentPid); }
                catch (Exception ex) { PetFiles.WriteJson(Path.Combine(config.directory,"capture-error.json"), new { error=ex.Message }); }
                sync.Wait(IntPtr.Zero);
            }
        }
    }
    private static void Capture(PetConfig config, int parentPid) {
        IntPtr desktop=PetNative.OpenDesktop(config.desktop,0,false,0x41);
        if (desktop==IntPtr.Zero) throw new InvalidOperationException("Cannot open virtual desktop ("+Marshal.GetLastWin32Error()+").");
        try {
            var windows=new List<IntPtr>();
            PetNative.SetLastError(0);
            if (!PetNative.EnumDesktopWindows(desktop, delegate(IntPtr w, IntPtr data) {
                uint pid; PetNative.GetWindowThreadProcessId(w,out pid);
                if (PetNative.IsIndicator(w) || PetNative.GetProp(w,"Newmark2DSH.TransferSource")!=IntPtr.Zero) return true;
                var className=new StringBuilder(256); PetNative.GetClassName(w,className,className.Capacity);
                // Input-method service windows are marked visible even without any
                // painted UI; PrintWindow turns their invisible rectangles black.
                string cls=className.ToString();
                if (cls=="IME" || cls=="MSCTFIME UI") return true;
                if (pid!=parentPid && pid!=Process.GetCurrentProcess().Id && PetNative.IsWindowVisible(w) && !PetNative.IsIconic(w)) windows.Add(w);
                return true;
            }, IntPtr.Zero) && Marshal.GetLastWin32Error()!=0) throw new InvalidOperationException("Cannot enumerate virtual desktop ("+Marshal.GetLastWin32Error()+").");
            Rectangle screen=SystemInformation.VirtualScreen;
            using (var composed=new Bitmap(screen.Width,screen.Height,PixelFormat.Format32bppRgb))
            using (var g=Graphics.FromImage(composed)) {
                g.Clear(Color.Black);
                int captured=0, failed=0, transparent=0;
                // EnumDesktopWindows is top-to-bottom; paint back-to-front.
                windows.Reverse();
                foreach (IntPtr w in windows) {
                    PetNative.Rect r;
                    if (!PetNative.GetWindowRect(w,out r)) continue;
                    int width=r.Right-r.Left, height=r.Bottom-r.Top;
                    if (width<=0 || height<=0 || width>16384 || height>16384 || (long)width*height>64000000) continue;
                    if (!screen.IntersectsWith(new Rectangle(r.Left,r.Top,width,height))) continue;
                    // PrintWindow renders DPI-unaware apps in logical pixels. Capture
                    // in that window's context, then scale to its physical screen rect.
                    IntPtr previousDpi=PetNative.SetThreadDpiAwarenessContext(PetNative.GetWindowDpiAwarenessContext(w));
                    Bitmap bitmap=null;
                    bool ok=false;
                    try {
                        PetNative.Rect logical;
                        if (!PetNative.GetWindowRect(w,out logical)) continue;
                        int lw=logical.Right-logical.Left, lh=logical.Bottom-logical.Top;
                        if (lw<=0 || lh<=0 || lw>16384 || lh>16384 || (long)lw*lh>64000000) continue;
                        bitmap=new Bitmap(lw,lh,PixelFormat.Format32bppRgb);
                        using (var wg=Graphics.FromImage(bitmap)) {
                            IntPtr dc=wg.GetHdc();
                            try { ok=PetNative.PrintWindow(w,dc,2); }
                            finally { wg.ReleaseHdc(dc); }
                        }
                    } finally { PetNative.SetThreadDpiAwarenessContext(previousDpi); }
                    if (bitmap!=null) using (bitmap) {
                        if (ok) {
                            // Measured 2026-10-27: several topmost, full-screen windows on this desktop
                            // (CEF-OSC-WIDGET, Windows.UI.Core.CoreWindow, IslandWindow) are transparent
                            // overlays. PrintWindow cannot reproduce their transparency, so each came back
                            // as an opaque black rectangle and, painted last, turned the whole preview
                            // black even though the windows underneath had captured fine (DSH lum=31,
                            // taskbar 42). A window that covers a quarter of the screen and captured as
                            // pure black is one of those overlays: skip it, do not paint over the desktop.
                            bool blank=width*height>=screen.Width*screen.Height/4;
                            int stepX=Math.Max(1,bitmap.Width/16), stepY=Math.Max(1,bitmap.Height/16);
                            for (int sx=0; blank && sx<bitmap.Width; sx+=stepX)
                                for (int sy=0; sy<bitmap.Height; sy+=stepY) {
                                    Color c=bitmap.GetPixel(sx,sy);
                                    if (c.R>2 || c.G>2 || c.B>2) { blank=false; break; }
                                }
                            if (blank) transparent++;
                            else { g.DrawImage(bitmap,new Rectangle(r.Left-screen.Left,r.Top-screen.Top,width,height)); captured++; }
                        }
                        else failed++;
                    }
                }
                string target=Path.Combine(config.directory,"frame.png"), temp=target+".tmp";
                composed.Save(temp,ImageFormat.Png);
                if (File.Exists(target)) File.Replace(temp,target,null); else File.Move(temp,target);
                PetFiles.WriteJson(Path.Combine(config.directory,"capture.json"),new {
                    captured=captured, failed=failed, transparent=transparent, desktop=config.desktop, bounds=PetNative.Bounds(screen),
                    utc=DateTime.UtcNow.ToString("o"), method="EnumDesktopWindows/PrintWindow", read_only=true
                });
            }
        } finally { PetNative.CloseDesktop(desktop); }
    }
}

// Time-based springs preserve position and velocity when an interaction reverses.
// Integrate with bounded substeps, independent of WinForms timer jitter.
internal sealed class PetSpring {
    internal double Value, Velocity, Target;
    internal PetSpring(double value) { Value=value; Target=1; }
    internal bool Moving { get { return Math.Abs(Target-Value)>0.001 || Math.Abs(Velocity)>0.01; } }
    internal void Step(double dt, double frequency, double damping) {
        int steps=Math.Max(1,(int)Math.Ceiling(dt/0.008)); double h=dt/steps;
        for (int i=0;i<steps;i++) { Velocity+=(frequency*frequency*(Target-Value)-2*damping*frequency*Velocity)*h; Value+=Velocity*h; }
        if (!Moving) { Value=Target; Velocity=0; }
    }
}

internal sealed class DesktopViewer : Form {
    private readonly PetConfig config;
    private readonly Microsoft.Web.WebView2.WinForms.WebView2 web=new Microsoft.Web.WebView2.WinForms.WebView2();
    private bool closed,busy,dirty;private double progress;private string frameSource="";private Bitmap frame;
    internal bool Ready,Primed;private int presentation;internal long PresentedFrames;internal bool HasFrame;
    internal double InitialScale=.08;
    internal string petLocale="zh";
    internal string Message="正在加载虚拟桌面…";
    internal void SetLocale(string locale){
        string next=string.Equals(locale,"en",StringComparison.OrdinalIgnoreCase)?"en":"zh";
        if(string.Equals(petLocale,next,StringComparison.Ordinal))return;
        bool wasDefault=Message=="正在加载虚拟桌面…"||Message=="Loading virtual desktop...";
        petLocale=next;
        if(wasDefault){Message=petLocale=="en"?"Loading virtual desktop...":"正在加载虚拟桌面…";Submit();}
    }
    internal Action Collapse;
    internal Rectangle FullBounds,ContentBounds;
    internal new Point Anchor;
    internal new double Scale;
    internal Bitmap Frame {get{return frame;}set{frame=value;HasFrame=value!=null;if(value!=null){using(var bytes=new MemoryStream()){value.Save(bytes,ImageFormat.Png);frameSource="data:image/png;base64,"+Convert.ToBase64String(bytes.ToArray());}}else frameSource="";Submit();}}
    internal DesktopViewer(PetConfig config) {
        this.config=config;Text="Newmark Virtual Desktop — Read Only";FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;
        StartPosition=FormStartPosition.Manual;AutoScaleMode=AutoScaleMode.None;KeyPreview=true;BackColor=Color.Magenta;TransparencyKey=Color.Magenta;
        web.Dock=DockStyle.Fill;web.DefaultBackgroundColor=Color.Transparent;
        web.CreationProperties=new Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties {UserDataFolder=config.menuCachePath??Path.Combine(config.directory,"viewer-cache")};
        Controls.Add(web);Shown+=delegate{Initialize();};
    }
    protected override CreateParams CreateParams {get{var cp=base.CreateParams;cp.ExStyle|=0x88;return cp;}}
    protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);PetNative.MarkViewer(Handle);}
    protected override void OnHandleDestroyed(EventArgs e){PetNative.UnmarkViewer(Handle);base.OnHandleDestroyed(e);}
    protected override bool ProcessCmdKey(ref Message msg,Keys keys){if(keys==Keys.Escape||keys==(Keys.Alt|Keys.F4))Collapse();return true;}
    private async void Initialize(){
        try{
            await web.EnsureCoreWebView2Async(null);if(closed)return;var core=web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled=false;core.Settings.AreDevToolsEnabled=false;core.Settings.AreBrowserAcceleratorKeysEnabled=false;core.Settings.IsZoomControlEnabled=false;core.Settings.IsStatusBarEnabled=false;
            core.PermissionRequested+=delegate(object sender,Microsoft.Web.WebView2.Core.CoreWebView2PermissionRequestedEventArgs e){e.State=Microsoft.Web.WebView2.Core.CoreWebView2PermissionState.Deny;};
            core.NewWindowRequested+=delegate(object sender,Microsoft.Web.WebView2.Core.CoreWebView2NewWindowRequestedEventArgs e){e.Handled=true;};
            core.WebMessageReceived+=delegate(object sender,Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs e){string value=e.TryGetWebMessageAsString();if(value=="ready"){Ready=true;Submit();web.Focus();}else if(value=="close")Collapse();else if(value.StartsWith("frame:")){PresentedFrames++;if(value=="frame:"+presentation+":0"){Primed=true;Opacity=1;}}};
            string file=Path.Combine(config.directory,"viewer.html");File.WriteAllText(file,ViewerHtml,Encoding.UTF8);string uri=new Uri(file).AbsoluteUri;
            core.NavigationStarting+=delegate(object sender,Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs e){if(e.Uri!=uri)e.Cancel=true;};
            core.Navigate(uri);
        }catch(Exception ex){Message=(petLocale=="en"?"Virtual desktop rendering unavailable: ":"虚拟桌面渲染不可用：")+ex.Message;Ready=false;Collapse();}
    }
    internal void SetFrameFile(string file,DateTime stamp){HasFrame=true;frameSource=new Uri(file).AbsoluteUri+"?v="+stamp.Ticks;Submit();}
    internal void ClearFrame(){HasFrame=false;frameSource="";Submit();}
    internal void BeginPresentation(){presentation++;Primed=false;Opacity=0;SetProgress(0);}
    internal void SetProgress(double value){
        progress=Math.Max(0,Math.Min(1,value));Scale=Math.Exp(Math.Log(InitialScale)*(1-progress));
        int w=Math.Max(1,(int)Math.Round(FullBounds.Width*Scale)),h=Math.Max(1,(int)Math.Round(FullBounds.Height*Scale));
        double travel=(Scale-InitialScale)/(1-InitialScale);
        double cx=Anchor.X+(FullBounds.Left+FullBounds.Width/2.0-Anchor.X)*travel,cy=Anchor.Y+(FullBounds.Top+FullBounds.Height/2.0-Anchor.Y)*travel;
        ContentBounds=progress>=1?FullBounds:new Rectangle((int)Math.Round(cx-w/2),(int)Math.Round(cy-h/2),w,h);
        if(Bounds!=FullBounds)Bounds=FullBounds;Submit();
    }
    private async void Submit(){
        dirty=true;if(!Ready||busy||closed)return;busy=true;
        try{while(dirty&&!closed){dirty=false;var state=new{progress=progress,initialScale=InitialScale,presentation=presentation,x=Anchor.X-FullBounds.Left,y=Anchor.Y-FullBounds.Top,width=FullBounds.Width,height=FullBounds.Height,src=frameSource,message=Message};await web.CoreWebView2.ExecuteScriptAsync("window.updateNewMate("+PetFiles.Json.Serialize(state)+")");}}
        catch(Exception ex){if(!closed)Message=ex.Message;}finally{busy=false;}
    }
    private const string ViewerHtml=@"<!doctype html><meta charset='utf-8'><meta http-equiv='Content-Security-Policy' content=""default-src 'none'; img-src data: file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'""><style>
    html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;user-select:none}#surface{position:absolute;inset:0;opacity:0;background:#000;transform-origin:0 0;will-change:transform,opacity;overflow:hidden}img{position:absolute;width:100%;height:100%;object-fit:contain}#caption{position:absolute;top:12px;left:12px;padding:8px 12px;background:#000e;color:white;font:14px 'Microsoft YaHei UI',sans-serif;border-radius:8px}#caption:empty{display:none}
    </style><div id='surface'><img id='frame'><div id='caption'></div></div><script>
    const surface=document.getElementById('surface'),picture=document.getElementById('frame'),caption=document.getElementById('caption');let latest,scheduled=false,src='';
    window.updateNewMate=state=>{latest=state;if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;const s=latest,p=s.progress,k=Math.exp(Math.log(s.initialScale)*(1-p)),t=(k-s.initialScale)/(1-s.initialScale),x=s.x*innerWidth/s.width,y=s.y*innerHeight/s.height,cx=x+(innerWidth/2-x)*t,cy=y+(innerHeight/2-y)*t;surface.style.transform='translate3d('+(cx-innerWidth*k/2)+'px,'+(cy-innerHeight*k/2)+'px,0) scale('+k+')';surface.style.opacity=Math.min(1,p*8);caption.textContent=s.message||'';if(s.src!==src){src=s.src;picture.src=src;picture.style.display=src?'block':'none';}window.chrome.webview.postMessage('frame:'+s.presentation+':'+p);});};
    document.addEventListener('keydown',e=>{e.preventDefault();e.stopPropagation();if(e.key==='Escape'||(e.altKey&&e.key==='F4'))window.chrome.webview.postMessage('close');},true);document.addEventListener('contextmenu',e=>e.preventDefault());window.chrome.webview.postMessage('ready');
    </script>";
    protected override void Dispose(bool disposing){closed=true;if(disposing){if(frame!=null)frame.Dispose();web.Dispose();}base.Dispose(disposing);}
}

// A passive, per-pixel-alpha message bubble. It follows the one shared pet,
// stays out of capture, never takes focus, and opens chat only on a user click.
internal sealed class DesktopBubble : Form {
    private PetSurface surface;
    private string message="";
    private int dpi=96,arrowX;
    internal Action OpenChat;
    private bool dark;
    internal long Expires;
    internal void SetTheme(bool value){if(dark==value)return;dark=value;if(Visible)Render();}
    internal void SetLocale(string locale){Text=string.Equals(locale,"en",StringComparison.OrdinalIgnoreCase)?"NewMate Message":"NewMate 消息";}
    internal DesktopBubble(){Text="NewMate 消息";FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;AutoScaleMode=AutoScaleMode.None;Cursor=Cursors.Hand;}
    protected override bool ShowWithoutActivation{get{return true;}}
    protected override CreateParams CreateParams{get{var cp=base.CreateParams;cp.ExStyle|=0x08080088;return cp;}}
    protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);PetNative.MarkPet(Handle);}
    protected override void OnHandleDestroyed(EventArgs e){PetNative.UnmarkPet(Handle);base.OnHandleDestroyed(e);}
    internal void Present(string text,Rectangle pet,int nextDpi,long now){
        message=text;dpi=nextDpi;float scale=dpi/96f;int width=(int)Math.Round(292*scale),height;
        using(var image=new Bitmap(1,1))using(var g=Graphics.FromImage(image))using(var font=new Font("Microsoft YaHei UI",13*scale,FontStyle.Regular,GraphicsUnit.Pixel)){
            height=(int)Math.Ceiling(Math.Min(130*scale,g.MeasureString(message,font,width-(int)(32*scale)).Height))+ (int)(58*scale);
        }
        Size=new Size(width,height);Expires=now+15000;PositionAbove(pet);if(!Visible)Show();Render();
    }
    internal void PositionAbove(Rectangle pet){
        float scale=dpi/96f;Rectangle area=Screen.FromRectangle(pet).WorkingArea;
        int x=Math.Max(area.Left+8,Math.Min(pet.Right-Width-(int)(13*scale),area.Right-Width-8));
        int y=Math.Max(area.Top+8,pet.Top-Height-(int)(6*scale));
        Point position=new Point(x,y);int nextArrow=Math.Max((int)(24*scale),Math.Min(Width-(int)(24*scale),pet.Left+pet.Width/2-x));
        bool changed=arrowX!=nextArrow;arrowX=nextArrow;if(Location!=position)Location=position;if(changed&&Visible)Render();
    }
    private void Render(){
        if(!IsHandleCreated)return;if(surface==null||surface.Bitmap.Width!=Width||surface.Bitmap.Height!=Height){if(surface!=null)surface.Dispose();surface=new PetSurface(Width,Height);}
        float scale=dpi/96f,radius=14*scale,tail=10*scale;var g=surface.Graphics;g.Clear(Color.Transparent);g.SmoothingMode=SmoothingMode.AntiAlias;
        using(var path=new GraphicsPath()){
            float right=Width-2,bottom=Height-tail-2;path.AddArc(1,1,radius*2,radius*2,180,90);path.AddArc(right-radius*2,1,radius*2,radius*2,270,90);path.AddArc(right-radius*2,bottom-radius*2,radius*2,radius*2,0,90);
            path.AddLine(right-radius,bottom,arrowX+tail,bottom);path.AddLine(arrowX+tail,bottom,arrowX,Height-2);path.AddLine(arrowX,Height-2,arrowX-tail,bottom);path.AddArc(1,bottom-radius*2,radius*2,radius*2,90,90);path.CloseFigure();
            using(var fill=new SolidBrush(dark?Color.FromArgb(252,35,36,40):Color.FromArgb(252,249,250,252)))g.FillPath(fill,path);using(var pen=new Pen(dark?Color.FromArgb(180,80,83,91):Color.FromArgb(65,80,90,110),Math.Max(1,scale)))g.DrawPath(pen,path);
        }
        using(var title=new Font("Microsoft YaHei UI",11*scale,FontStyle.Bold,GraphicsUnit.Pixel))using(var font=new Font("Microsoft YaHei UI",13*scale,FontStyle.Regular,GraphicsUnit.Pixel))using(var brush=new SolidBrush(dark?Color.FromArgb(241,242,245):Color.FromArgb(35,38,43)))using(var format=new StringFormat{Trimming=StringTrimming.EllipsisCharacter,FormatFlags=StringFormatFlags.LineLimit}){
            g.DrawString("NewMate",title,brush,16*scale,11*scale);g.DrawString("×",font,brush,Width-30*scale,9*scale);g.DrawString(message,font,brush,new RectangleF(16*scale,35*scale,Width-32*scale,Height-52*scale),format);
        }
        g.Flush(FlushIntention.Sync);var location=new PetNative.Point(Left,Top);var origin=new PetNative.Point(0,0);var size=new PetNative.Size(Width,Height);var blend=new PetNative.Blend{Alpha=255,Format=1};
        PetNative.UpdateLayeredWindow(Handle,IntPtr.Zero,ref location,ref size,surface.DC,ref origin,0,ref blend,2);
    }
    protected override void OnMouseClick(MouseEventArgs e){base.OnMouseClick(e);if(e.Button!=MouseButtons.Left)return;if(e.X<Width-40*dpi/96f||e.Y>32*dpi/96f){if(OpenChat!=null)OpenChat();}Hide();}
    protected override void Dispose(bool disposing){if(disposing&&surface!=null){surface.Dispose();surface=null;}base.Dispose(disposing);}
}

internal sealed class DesktopPet : Form {
    private readonly PetConfig config;
    private readonly string configPath;
    private readonly long ownerIdentity;
    private readonly PetFrameClock timer;
    private PetSurface surface;
    private Bitmap painted;
    private byte[] basePixels,paintPixels;
    private int pixelStride;
    private double[] outlineCos,outlineSin;
    private readonly Stopwatch clock=Stopwatch.StartNew();
    private Bitmap body, sprite;
    private readonly PetSpring stretchX=new PetSpring(0.18), stretchY=new PetSpring(0.08), reveal=new PetSpring(0);
    private DshPetMenu dshMenu;
    private NativeCapsuleInput fallbackInput;
    private readonly List<object> submittedInputs=new List<object>();
    private double sizeMultiplier=1;
    private DateTime settingsStamp=DateTime.MinValue;
    private long lastSettingsPoll;
    private int currentDpi, padding, topPadding, bodyMargin;
    private long appearedAt, previousTick, exitStarted=-1;
    private string expressionName="neutral", expressionId="", lastRemoteExpressionId="";
    private string remoteExpressionName="neutral";
    private long expressionExpiresUtc=0, expressionStartedAt=0, remoteExpressionExpiresUtc=0;
    private string prevExpressionName="neutral";
    private long prevExpressionFadeStart=0, prevExpressionFadeMs=420;
    private double prevExpressionElapsed=0;
    private System.Windows.Forms.Timer voiceTimer;
    private PetVoiceRecorder voiceRecorder;
    private string activeVoiceId="", voicePhase="idle", voiceDetail="", voiceSessionId="", voicePendingTailWav="", sharedDraftText="";
    private long voiceRequestedTick=0;
    private int voiceSeq=0, voiceSegStartBytes=0, voiceLastSentBytes=0, voiceLastReqTick=0, lastRemoteVoiceRev=-1, lastRemoteDraftRev=-1;
    private bool voiceStopping=false, voiceActiveHasUncommitted=false, remoteVoiceActive=false;
    private bool viewerOpening, allowClose, trimCanvas;
    private readonly List<Point> outline=new List<Point>();
    private readonly List<double> phases=new List<double>();
    private DesktopViewer viewer,cachedViewer;
    private Process capture;
    private DateTime captureStarted, lastFrame=DateTime.MinValue, retryAfter=DateTime.MinValue;
    private long lastStatus, lastRaise;
    private Point pressScreen, pressLocation;
    private bool pressed, dragged, expanded, anyExpanded;
    private int frameCount;
    private string captureError="";
    private string settingsError="";
    private bool companion,cu=true;
    private long pendingClick=-1,ignoreClickUntil=-1;
    private long lastClickAt=-1;
    private Point lastClickPoint;
    private readonly List<object> hostNotices=new List<object>();
    private string noticeThread="";
    private readonly HashSet<string> shownNotices=new HashSet<string>();
    private int notificationCount;
    private DesktopBubble bubble;
    private string bubbleId="",bubbleThread="";
    private bool bubbleDark=true;
    private string petLocale="zh";
    private bool IsEn(){return string.Equals(petLocale,"en",StringComparison.OrdinalIgnoreCase);}
    private long readerUntil;
    private static long UtcMillis(){return(DateTime.UtcNow.Ticks-621355968000000000L)/10000;}
    private bool ReaderFocused(){
        if(readerUntil<=UtcMillis()||String.IsNullOrEmpty(config.dshExe))return false;
        try{uint pid;PetNative.GetWindowThreadProcessId(PetNative.GetForegroundWindow(),out pid);return String.Equals(Process.GetProcessById((int)pid).MainModule.FileName,config.dshExe,StringComparison.OrdinalIgnoreCase);}catch{return false;}
    }

    private DesktopPet(PetConfig config) {
        this.config=config; this.configPath=""; ownerIdentity=0;
        FormBorderStyle=FormBorderStyle.None; ShowInTaskbar=false;
        StartPosition=FormStartPosition.Manual; AutoScaleMode=AutoScaleMode.None;
        LoadScale();
        BuildBody((int)PetNative.GetDpiForSystem());
        cu=false;
        stretchX.Value=1; stretchX.Target=1;
        stretchY.Value=1; stretchY.Target=1;
    }

    private static Color WithAlpha(Color c,float factor){
        int a=(int)Math.Round(c.A*Math.Max(0f,Math.Min(1f,factor)));
        if(a<0)a=0; if(a>255)a=255;
        return Color.FromArgb(a,c.R,c.G,c.B);
    }
    private static double EaseOutCubic(double u){
        double t=Math.Max(0.0,Math.Min(1.0,u));
        double k=1.0-t;
        return 1.0-k*k*k;
    }
    private static double EaseInOutCubic(double u){
        double t=Math.Max(0.0,Math.Min(1.0,u));
        return t<0.5?4.0*t*t*t:1.0-Math.Pow(-2.0*t+2.0,3.0)/2.0;
    }
    private void TransitionExpression(string nextName,long nextExp,bool forcePop){
        long nowTime=clock.ElapsedMilliseconds;
        if(nextName==expressionName){
            expressionExpiresUtc=nextExp;
            if(forcePop && nextName!="neutral"){
                expressionStartedAt=nowTime;
                if(nextName=="idea"){ stretchX.Velocity-=1.8; stretchY.Velocity+=2.4; }
                else if(nextName=="happy"){ stretchX.Velocity+=1.8; stretchY.Velocity-=1.6; }
                else if(nextName=="confused"){ stretchX.Velocity-=1.0; stretchY.Velocity+=1.2; }
                else if(nextName=="working"){ stretchX.Velocity+=0.9; stretchY.Velocity-=0.7; }
                else if(nextName=="thinking"){ stretchX.Velocity-=0.6; stretchY.Velocity+=0.7; }
                else if(nextName=="listening"){ stretchX.Velocity-=0.9; stretchY.Velocity+=1.3; }
            }
            return;
        }
        if(expressionName!="neutral"){
            prevExpressionName=expressionName;
            prevExpressionElapsed=(nowTime-expressionStartedAt)/1000.0;
            prevExpressionFadeStart=nowTime;
            prevExpressionFadeMs=(nextName=="neutral")?420:240;
        }
        expressionName=nextName;
        expressionExpiresUtc=nextExp;
        expressionStartedAt=nowTime;
        if(nextName=="idea"){ stretchX.Velocity-=1.8; stretchY.Velocity+=2.4; }
        else if(nextName=="happy"){ stretchX.Velocity+=1.8; stretchY.Velocity-=1.6; }
        else if(nextName=="confused"){ stretchX.Velocity-=1.0; stretchY.Velocity+=1.2; }
        else if(nextName=="working"){ stretchX.Velocity+=0.9; stretchY.Velocity-=0.7; }
        else if(nextName=="thinking"){ stretchX.Velocity-=0.6; stretchY.Velocity+=0.7; }
        else if(nextName=="listening"){ stretchX.Velocity-=0.9; stretchY.Velocity+=1.3; }
        else if(nextName=="neutral"){ stretchX.Velocity+=0.4; stretchY.Velocity-=0.3; }
    }

    internal static void RenderExpressionToPng(PetConfig config, string expr, double elapsedSeconds, string outPng, float alpha, bool exiting) {
        string dir=Path.GetDirectoryName(Path.GetFullPath(outPng));
        if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        using (var pet=new DesktopPet(config)) {
            pet.expressionName=String.IsNullOrEmpty(expr) ? "neutral" : expr.Trim().ToLowerInvariant();
            using (var bmp=new Bitmap(pet.Width,pet.Height,PixelFormat.Format32bppArgb)) {
                using (var g=Graphics.FromImage(bmp)) {
                    g.Clear(Color.Transparent);
                    float w=(float)pet.body.Width, h=(float)pet.body.Height;
                    float sx0=(pet.Width-w)/2f, sy0=(float)(pet.Height-pet.padding)-h;
                    g.DrawImage(pet.painted,new RectangleF(sx0,sy0,w,h));
                    if (pet.expressionName!="neutral" && pet.body!=null && pet.body.Width>0 && pet.body.Height>0) {
                        float mx=w*pet.bodyMargin/(float)pet.body.Width, my=h*pet.bodyMargin/(float)pet.body.Height;
                        var sr=new RectangleF(sx0+mx,sy0+my,Math.Max(1f,w-2f*mx),Math.Max(1f,h-2f*my));
                        pet.DrawExpression(g,sr,pet.expressionName,elapsedSeconds,alpha,exiting,true);
                    }
                    g.Flush(FlushIntention.Sync);
                }
                bmp.Save(outPng,ImageFormat.Png);
            }
        }
    }

    internal DesktopPet(PetConfig config, string configPath) {
        this.config=config; this.configPath=configPath; ownerIdentity=PetFiles.Identity(config.ownerPid);
        Text="NewMate";
        FormBorderStyle=FormBorderStyle.None; ShowInTaskbar=false;
        StartPosition=FormStartPosition.Manual; AutoScaleMode=AutoScaleMode.None;
        Cursor=Cursors.Hand;
        SetStyle(ControlStyles.StandardClick|ControlStyles.StandardDoubleClick,true);
        LoadScale();
        BuildBody((int)PetNative.GetDpiForSystem());
        PollCompanion();
        Rectangle area=Screen.FromPoint(Cursor.Position).WorkingArea;
        Location=new Point(area.Right-Width-24,area.Bottom-Height-24);
        timer=new PetFrameClock(this,delegate{Tick(this,EventArgs.Empty);});
        voiceTimer=new System.Windows.Forms.Timer();
        voiceTimer.Interval=120;
        voiceTimer.Tick+=OnGlobalVoiceTick;
        Shown+=delegate { appearedAt=previousTick=clock.ElapsedMilliseconds; Render(); WriteStatus(); timer.Start(); BeginInvoke((Action)delegate{if(!String.IsNullOrEmpty(config.menuShellPath)&&File.Exists(config.menuShellPath)){EnsureCapsuleHost();dshMenu.Warm();}}); };
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var cp=base.CreateParams; cp.ExStyle|=0x08080088; cp.ClassStyle|=0x8; return cp; } }
    protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); PetNative.MarkPet(Handle); }
    protected override void OnHandleDestroyed(EventArgs e) { PetNative.UnmarkPet(Handle); base.OnHandleDestroyed(e); }

    private void BuildBody(int dpi) {
        currentDpi=dpi;
        int margin=Math.Max(4,dpi/24), width=Math.Max(24,(int)Math.Round(120*sizeMultiplier*dpi/96));
        bodyMargin=margin;
        if (sprite==null) using (var original=new Bitmap(config.asset)) {
            int left=original.Width, top=original.Height, right=0, bottom=0;
            for (int y=0;y<original.Height;y++) for (int x=0;x<original.Width;x++) if (original.GetPixel(x,y).A>8) {
                left=Math.Min(left,x); top=Math.Min(top,y); right=Math.Max(right,x); bottom=Math.Max(bottom,y);
            }
            if (left>right) throw new InvalidOperationException("Pet image has no visible pixels.");
            sprite=original.Clone(new Rectangle(left,top,right-left+1,bottom-top+1),PixelFormat.Format32bppArgb);
        }
        int height=sprite.Height*width/sprite.Width;
        if (body!=null) body.Dispose();
        body=new Bitmap(width+margin*2,height+margin*2,PixelFormat.Format32bppArgb);
        using (var g=Graphics.FromImage(body)) {
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.DrawImage(sprite,new Rectangle(margin,margin,width,height));
        }
        padding=(int)Math.Ceiling(Math.Max(body.Width,body.Height)*0.16);
        topPadding=(int)Math.Ceiling(Math.Max(body.Width,body.Height)*0.40);
        Size=new Size(body.Width+padding*2,body.Height+topPadding+padding);
        outline.Clear(); phases.Clear();
        if(painted!=null)painted.Dispose();painted=(Bitmap)body.Clone();
        var pixels=body.LockBits(new Rectangle(Point.Empty,body.Size),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
        byte[] data=new byte[pixels.Stride*body.Height];
        int stride=pixels.Stride;
        try { Marshal.Copy(pixels.Scan0,data,0,data.Length); } finally { body.UnlockBits(pixels); }
        pixelStride=stride;basePixels=data;paintPixels=new byte[data.Length];
        int radius=Math.Max(2,(int)Math.Round(2.0*dpi/96));
        // Dilate the alpha silhouette, subtract its body: no rectangular border,
        // and no strokes around the eyes or other opaque internal details.
        for (int y=0;y<body.Height;y++) for (int x=0;x<body.Width;x++) {
            if (data[y*stride+x*4+3]>=128) continue;
            bool nearby=false;
            for (int dy=-radius;dy<=radius && !nearby;dy++) for (int dx=-radius;dx<=radius;dx++) {
                if (dx*dx+dy*dy>radius*radius) continue;
                int xx=x+dx, yy=y+dy;
                if (xx>=0 && yy>=0 && xx<body.Width && yy<body.Height && data[yy*stride+xx*4+3]>=128) { nearby=true; break; }
            }
            if (nearby) { outline.Add(new Point(x,y)); phases.Add((Math.Atan2(y-body.Height/2.0,x-body.Width/2.0)+Math.PI)/(2*Math.PI)); }
        }
        outlineCos=new double[phases.Count];outlineSin=new double[phases.Count];
        for(int i=0;i<phases.Count;i++){outlineCos[i]=Math.Cos(4*Math.PI*phases[i]);outlineSin[i]=Math.Sin(4*Math.PI*phases[i]);}
    }

    private void EnsureCapsuleHost() {
        if(dshMenu==null) {
            dshMenu=new DshPetMenu(config,ChangeScale,WriteStatus,delegate(Point point){if(exitStarted<0)PresentFallbackInput();},SubmitInput,ToggleLocalVoice,HandleLocalDraftChanged);
            dshMenu.SetTheme(bubbleDark);
            dshMenu.SetLocale(petLocale);
            if (!String.IsNullOrEmpty(sharedDraftText) || lastRemoteDraftRev >= 0) dshMenu.SetSharedDraft(sharedDraftText, lastRemoteDraftRev);
            if (voicePhase != "idle" || !String.IsNullOrEmpty(voiceDetail)) dshMenu.SetExternalVoiceState(voicePhase, voiceDetail);
        }
    }
    private void PresentFallbackInput() {
        if(exitStarted>=0)return;
        if(fallbackInput==null) fallbackInput=new NativeCapsuleInput(SubmitInput,WriteStatus,config.directory,ToggleLocalVoice,HandleLocalDraftChanged);
        fallbackInput.ApplyTheme(bubbleDark);
        fallbackInput.SetLocale(petLocale);
        fallbackInput.SetSharedDraft(sharedDraftText);
        fallbackInput.SetExternalVoiceState(voicePhase, voiceDetail);
        fallbackInput.Present(Bounds);
    }
    private bool IsVoiceListeningActive() {
        return (voiceRecorder != null && voiceRecorder.IsRecording) || remoteVoiceActive;
    }
    private void SyncListeningExpression(bool listening) {
        if (listening) {
            TransitionExpression("listening", 0, expressionName != "listening");
        } else if (expressionName == "listening") {
            if (remoteExpressionName != "neutral" && remoteExpressionName != "listening" && (remoteExpressionExpiresUtc == 0 || UtcMillis() < remoteExpressionExpiresUtc)) {
                TransitionExpression(remoteExpressionName, remoteExpressionExpiresUtc, false);
            } else {
                TransitionExpression("neutral", 0, false);
            }
        }
    }
    private void PushCapsuleVoiceState(string phase, string detail) {
        voicePhase = String.IsNullOrEmpty(phase) ? "idle" : phase;
        voiceDetail = detail ?? "";
        if (dshMenu != null) dshMenu.SetExternalVoiceState(voicePhase, voiceDetail);
        if (fallbackInput != null) fallbackInput.SetExternalVoiceState(voicePhase, voiceDetail);
    }
    private void PushCapsuleVoiceResult(string text, string sid, int seq, bool commit, string syncedDraft) {
        if (syncedDraft != null) sharedDraftText = syncedDraft;
        if (dshMenu != null) dshMenu.PushVoiceResult(text, sid, seq, commit, syncedDraft);
        if (fallbackInput != null && syncedDraft != null) fallbackInput.SetSharedDraft(syncedDraft);
    }
    private void PushCapsuleDraft(string text, int rev) {
        string next = text ?? "";
        sharedDraftText = next;
        if (dshMenu != null) dshMenu.SetSharedDraft(next, rev);
        if (fallbackInput != null) fallbackInput.SetSharedDraft(next);
    }
    private void WritePetVoiceState(string origin, bool active, string phase, string err, int cmdRev) {
        if (String.IsNullOrEmpty(config.directory)) return;
        PetFiles.WriteJson(Path.Combine(config.directory, "pet-voice-state.json"), new {
            eventId = Guid.NewGuid().ToString("N"),
            origin = origin ?? "pet",
            active = active,
            phase = String.IsNullOrEmpty(phase) ? (active ? "recording" : "idle") : phase,
            error = err ?? "",
            sessionId = voiceSessionId ?? "",
            cmdRev = cmdRev,
            at = DateTime.UtcNow.ToString("o")
        });
    }
    private void HandleLocalDraftChanged(string text) {
        string next = (text ?? "").Replace("\r\n", "\n");
        if (next.Length > 16000) next = next.Substring(0, 16000);
        sharedDraftText = next;
        if (!String.IsNullOrEmpty(config.directory)) {
            PetFiles.WriteJson(Path.Combine(config.directory, "pet-draft.json"), new {
                id = Guid.NewGuid().ToString("N"),
                text = next,
                at = DateTime.UtcNow.ToString("o")
            });
        }
    }
    private void DispatchGlobalVoiceRequest(string wavName, bool commit) {
        string id = Guid.NewGuid().ToString("N");
        activeVoiceId = id;
        voiceRequestedTick = Environment.TickCount;
        voiceLastReqTick = Environment.TickCount;
        PetFiles.WriteJson(Path.Combine(config.directory, "pet-voice-req.json"), new {
            id = id,
            sessionId = voiceSessionId,
            seq = ++voiceSeq,
            wavName = wavName,
            final = commit,
            commit = commit,
            at = DateTime.UtcNow.ToString("o")
        });
    }
    private void DeletePendingVoiceTail() {
        if (!String.IsNullOrEmpty(voicePendingTailWav) && !String.IsNullOrEmpty(config.directory)) {
            try { File.Delete(Path.Combine(config.directory, voicePendingTailWav)); } catch { }
            voicePendingTailWav = "";
        }
    }
    private void CancelGlobalVoiceRecorder() {
        if (voiceTimer != null) voiceTimer.Stop();
        activeVoiceId = "";
        voiceStopping = false;
        voiceActiveHasUncommitted = false;
        DeletePendingVoiceTail();
        if (voiceRecorder != null) {
            try { voiceRecorder.Dispose(); } catch { }
            voiceRecorder = null;
        }
    }
    private void StartGlobalVoice(string origin, string sessionId, int cmdRev) {
        if (exitStarted >= 0 || String.IsNullOrEmpty(config.directory)) return;
        if (voiceRecorder != null && voiceRecorder.IsRecording) {
            SyncListeningExpression(true);
            PushCapsuleVoiceState("recording", "");
            Render();
            return;
        }
        if (voiceRecorder != null) { try { voiceRecorder.Dispose(); } catch { } voiceRecorder = null; }
        voiceRecorder = new PetVoiceRecorder();
        string startErr;
        if (!voiceRecorder.Start(out startErr)) {
            voiceRecorder.Dispose();
            voiceRecorder = null;
            remoteVoiceActive = false;
            SyncListeningExpression(false);
            PushCapsuleVoiceState("error", startErr);
            WritePetVoiceState(origin, false, "error", startErr, cmdRev);
            Render();
            WriteStatus();
            return;
        }
        voiceSessionId = String.IsNullOrEmpty(sessionId) ? Guid.NewGuid().ToString("N") : sessionId;
        voiceSeq = 0;
        voiceSegStartBytes = 0;
        voiceLastSentBytes = 0;
        voiceLastReqTick = Environment.TickCount;
        voiceStopping = false;
        voiceActiveHasUncommitted = false;
        DeletePendingVoiceTail();
        SyncListeningExpression(true);
        PushCapsuleVoiceState("recording", "");
        WritePetVoiceState(origin, true, "recording", "", cmdRev);
        if (voiceTimer != null) voiceTimer.Start();
        Render();
        WriteStatus();
    }
    private void StopGlobalVoice(string origin, int cmdRev) {
        if (String.IsNullOrEmpty(config.directory)) return;
        if (voiceRecorder != null && voiceRecorder.IsRecording) {
            voiceStopping = true;
            string tailWavName = "pet-voice-" + Guid.NewGuid().ToString("N") + ".wav";
            string tailWavPath = Path.Combine(config.directory, tailWavName);
            int endBytes;
            string err;
            bool hasAudio = voiceRecorder.HasSpeechSince(voiceSegStartBytes);
            bool saved = hasAudio && voiceRecorder.StopAndSnapshotRange(voiceSegStartBytes, tailWavPath, out endBytes, out err);
            try { voiceRecorder.Dispose(); } catch { }
            voiceRecorder = null;
            remoteVoiceActive = false;
            SyncListeningExpression(false);
            if (!String.IsNullOrEmpty(activeVoiceId)) {
                if (saved) voicePendingTailWav = tailWavName;
                PushCapsuleVoiceState("transcribing", "");
                WritePetVoiceState(origin, false, "transcribing", "", cmdRev);
                Render();
                WriteStatus();
                return;
            }
            if (saved) {
                DispatchGlobalVoiceRequest(tailWavName, true);
                PushCapsuleVoiceState("transcribing", "");
                WritePetVoiceState(origin, false, "transcribing", "", cmdRev);
                if (voiceTimer != null) voiceTimer.Start();
            } else {
                voiceStopping = false;
                if (voiceActiveHasUncommitted) PushCapsuleVoiceResult("", voiceSessionId, ++voiceSeq, true, sharedDraftText);
                voiceActiveHasUncommitted = false;
                if (voiceTimer != null) voiceTimer.Stop();
                PushCapsuleVoiceState("idle", "");
                WritePetVoiceState(origin, false, "idle", "", cmdRev);
            }
            Render();
            WriteStatus();
            return;
        }
        remoteVoiceActive = false;
        SyncListeningExpression(false);
        PushCapsuleVoiceState("idle", "");
        WritePetVoiceState(origin, false, "idle", "", cmdRev);
        Render();
        WriteStatus();
    }
    private void ToggleLocalVoice() {
        if (exitStarted >= 0 || String.IsNullOrEmpty(config.directory)) return;
        if (voicePhase == "transcribing" || voiceStopping) return;
        if (IsVoiceListeningActive()) StopGlobalVoice("pet", lastRemoteVoiceRev);
        else StartGlobalVoice("pet", Guid.NewGuid().ToString("N"), lastRemoteVoiceRev);
    }
    private void OnGlobalVoiceTick(object sender, EventArgs e) {
        if (exitStarted >= 0 || String.IsNullOrEmpty(config.directory)) {
            if (voiceTimer != null) voiceTimer.Stop();
            return;
        }
        if (!String.IsNullOrEmpty(activeVoiceId)) {
            if (unchecked(Environment.TickCount - voiceRequestedTick) > 35000) {
                CancelGlobalVoiceRecorder();
                remoteVoiceActive = false;
                SyncListeningExpression(false);
                string timeoutMsg = IsEn() ? "Speech transcription timed out" : "语音转写超时";
                PushCapsuleVoiceState("error", timeoutMsg);
                WritePetVoiceState("pet", false, "error", timeoutMsg, lastRemoteVoiceRev);
                Render();
                return;
            }
            string resPath = Path.Combine(config.directory, "pet-voice-res.json");
            if (File.Exists(resPath)) {
                try {
                    var res = PetFiles.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(resPath));
                    if (res != null && res.ContainsKey("id") && Convert.ToString(res["id"]) == activeVoiceId) {
                        activeVoiceId = "";
                        bool ok = res.ContainsKey("ok") && Convert.ToBoolean(res["ok"]);
                        bool commit = res.ContainsKey("commit") && Convert.ToBoolean(res["commit"]);
                        string syncedDraft = res.ContainsKey("draft") ? Convert.ToString(res["draft"]) : null;
                        if (ok) {
                            string text = res.ContainsKey("text") ? Convert.ToString(res["text"]) : "";
                            bool finalCommit = commit || (voiceStopping && String.IsNullOrEmpty(voicePendingTailWav));
                            PushCapsuleVoiceResult(text, voiceSessionId, voiceSeq, finalCommit, syncedDraft);
                            voiceActiveHasUncommitted = !finalCommit;
                        } else if (commit || voiceStopping) {
                            string err = res.ContainsKey("error") ? Convert.ToString(res["error"]) : "";
                            CancelGlobalVoiceRecorder();
                            remoteVoiceActive = false;
                            SyncListeningExpression(false);
                            PushCapsuleVoiceState("error", err);
                            WritePetVoiceState("pet", false, "error", err, lastRemoteVoiceRev);
                            Render();
                            return;
                        }
                        if (voiceStopping) {
                            if (!String.IsNullOrEmpty(voicePendingTailWav)) {
                                string nextWav = voicePendingTailWav;
                                voicePendingTailWav = "";
                                DispatchGlobalVoiceRequest(nextWav, true);
                                return;
                            }
                            voiceStopping = false;
                            if (voiceTimer != null) voiceTimer.Stop();
                            PushCapsuleVoiceState("idle", "");
                            WritePetVoiceState("pet", false, "idle", "", lastRemoteVoiceRev);
                            SyncListeningExpression(false);
                            Render();
                            return;
                        }
                    }
                } catch { }
            }
            return;
        }
        if (voiceRecorder == null || !voiceRecorder.IsRecording) {
            if (voiceStopping) {
                voiceStopping = false;
                if (voiceTimer != null) voiceTimer.Stop();
                PushCapsuleVoiceState("idle", "");
                WritePetVoiceState("pet", false, "idle", "", lastRemoteVoiceRev);
                SyncListeningExpression(false);
                Render();
            }
            return;
        }
        if (!voiceRecorder.HasSpeechSince(voiceSegStartBytes)) return;
        int totalBytes = voiceRecorder.TotalBytes;
        int silenceMs = unchecked(Environment.TickCount - voiceRecorder.LastSpeechTick);
        int elapsedMs = unchecked(Environment.TickCount - voiceLastReqTick);
        bool shouldCommit = silenceMs >= 850 || (totalBytes - voiceSegStartBytes) >= (16000 * 2 * 15);
        bool shouldPartial = !shouldCommit && (totalBytes - voiceLastSentBytes) >= 16000 && elapsedMs >= 850;
        if (!shouldCommit && !shouldPartial) return;
        string wavName = "pet-voice-" + Guid.NewGuid().ToString("N") + ".wav";
        string wavPath = Path.Combine(config.directory, wavName);
        int endBytes;
        string snapErr;
        if (!voiceRecorder.SnapshotRange(voiceSegStartBytes, wavPath, out endBytes, out snapErr)) return;
        if (shouldCommit) {
            voiceSegStartBytes = endBytes;
            voiceLastSentBytes = endBytes;
            voiceActiveHasUncommitted = false;
        } else {
            voiceLastSentBytes = endBytes;
            voiceActiveHasUncommitted = true;
        }
        DispatchGlobalVoiceRequest(wavName, shouldCommit);
    }
    private void SubmitInput(string text) {
        string clean=text==null ? "" : text.Replace("\r\n","\n").Trim();
        if(clean.Length==0)return;
        if(clean.Length>16000)clean=clean.Substring(0,16000);
        PushCapsuleDraft("", lastRemoteDraftRev);
        submittedInputs.Add(new{id=Guid.NewGuid().ToString(),text=clean,at=DateTime.UtcNow.ToString("o")});
        while(submittedInputs.Count>32)submittedInputs.RemoveAt(0);
        PetFiles.WriteJson(Path.Combine(config.directory,"pet-inputs.json"),submittedInputs);
        stretchX.Value=1.09; stretchY.Value=0.91; stretchX.Target=stretchY.Target=1;
        Render(); WriteStatus();
    }
    private void LoadScale() {
        // Read before the first bitmap/window is built: no default-size flash.
        if (String.IsNullOrEmpty(config.settingsPath) || !File.Exists(config.settingsPath)) return;
        try {
            var saved=PetFiles.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(config.settingsPath));
            double value=Convert.ToDouble(saved["size_multiplier"]);
            if (Double.IsNaN(value) || Double.IsInfinity(value) || value<0.3 || value>3) throw new InvalidDataException("Invalid saved pet size");
            if (!saved.ContainsKey("version") || Convert.ToInt32(saved["version"])<2) value/=0.75;
            if(value>3)throw new InvalidDataException("Invalid legacy size");
            sizeMultiplier=value;settingsStamp=File.GetLastWriteTimeUtc(config.settingsPath);
        } catch (Exception ex) { settingsError=ex.Message; }
    }
    private void SaveScale() {
        if (String.IsNullOrEmpty(config.settingsPath)) return;
        string temporary=config.settingsPath+"."+Process.GetCurrentProcess().Id+".tmp";
        try {
            Directory.CreateDirectory(Path.GetDirectoryName(config.settingsPath));
            File.WriteAllText(temporary,PetFiles.Json.Serialize(new { version=2,size_multiplier=sizeMultiplier,updated_at=DateTime.UtcNow.ToString("o") }));
            if (File.Exists(config.settingsPath)) File.Replace(temporary,config.settingsPath,null); else File.Move(temporary,config.settingsPath);
            settingsStamp=File.GetLastWriteTimeUtc(config.settingsPath);settingsError="";
        } catch (Exception ex) { settingsError=ex.Message; }
        finally { try { if(File.Exists(temporary)) File.Delete(temporary); } catch(IOException) { } }
    }
    private void ChangeScale(double factor) {ApplyScale(factor,true);}
    private void ApplyScale(double factor,bool persist) {
        if (exitStarted>=0) return;
        if(Double.IsNaN(factor)||Double.IsInfinity(factor)||factor<.3||factor>3)return;
        if (factor==sizeMultiplier) { if(persist)SaveScale(); WriteStatus(); return; }
        double anchorX=Left+Width/2.0; int anchorY=Top+Height-padding;
        int oldWidth=body.Width, oldHeight=body.Height;
        Size oldCanvas=Size;
        sizeMultiplier=Math.Max(0.3,Math.Min(3,factor));
        if(persist)SaveScale();
        if(dshMenu!=null)dshMenu.UpdateScale(sizeMultiplier);
        BuildBody(currentDpi);
        // Retain enough transparent canvas for the old visual size while shrinking
        // (including 200% -> 50%). Trim it only after the spring has settled.
        Size=new Size(Math.Max(Width,oldCanvas.Width),Math.Max(Height,oldCanvas.Height));
        trimCanvas=true;
        stretchX.Value*=oldWidth/(double)body.Width; stretchY.Value*=oldHeight/(double)body.Height;
        stretchX.Velocity*=oldWidth/(double)body.Width; stretchY.Velocity*=oldHeight/(double)body.Height;
        stretchX.Target=stretchY.Target=1;
        Location=new Point((int)Math.Round(anchorX-Width/2.0),anchorY-Height+padding);
        KeepVisible(); Render(); WriteStatus();
    }

    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if (e.Button!=MouseButtons.Left || exitStarted>=0) return;
        // MouseDown coordinates belong to the delivered event. Cursor.Position may
        // already be a newer physical move by the time the UI dequeues this event.
        pressed=true; dragged=false; pressScreen=PointToScreen(e.Location); pressLocation=Location; Capture=true;
        stretchX.Target=1.1; stretchY.Target=0.86;
    }
    protected override void OnMouseMove(MouseEventArgs e) {
        base.OnMouseMove(e);
        if (!pressed) return;
        Point p=Cursor.Position;
        if (Math.Abs(p.X-pressScreen.X)>SystemInformation.DragSize.Width/2 || Math.Abs(p.Y-pressScreen.Y)>SystemInformation.DragSize.Height/2) dragged=true;
        if (!dragged) return;
        Location=new Point(pressLocation.X+p.X-pressScreen.X,pressLocation.Y+p.Y-pressScreen.Y);
        Render();
    }
    protected override void OnMouseUp(MouseEventArgs e) {
        base.OnMouseUp(e);
        if (exitStarted>=0) return;
        if (e.Button==MouseButtons.Right) {
            if(dshMenu!=null && (dshMenu.Open || unchecked(Environment.TickCount-dshMenu.LastDismissTick)<220)) {
                if(dshMenu.Open)dshMenu.Dismiss();
                return;
            }
            if(fallbackInput!=null && (fallbackInput.Open || unchecked(Environment.TickCount-fallbackInput.LastDismissTick)<220)) {
                if(fallbackInput.Open)fallbackInput.Dismiss();
                return;
            }
            if(!String.IsNullOrEmpty(config.menuShellPath) && File.Exists(config.menuShellPath)) {
                EnsureCapsuleHost();
                dshMenu.Present(PointToScreen(e.Location),sizeMultiplier,Bounds);
            } else PresentFallbackInput();
            return;
        }
        if (!pressed || e.Button!=MouseButtons.Left) return;
        bool toggle=!dragged;
        if (dragged) {
            lastClickAt=-1;
            Point final=PointToScreen(e.Location);
            Location=new Point(pressLocation.X+final.X-pressScreen.X,pressLocation.Y+final.Y-pressScreen.Y);
        }
        pressed=false; Capture=false;
        stretchX.Target=stretchY.Target=1;
        KeepVisible();
        if (toggle && clock.ElapsedMilliseconds>=ignoreClickUntil) {
            if(companion) {
                long clickTime=clock.ElapsedMilliseconds;Point clickPoint=PointToScreen(e.Location);
                if(lastClickAt>=0&&clickTime-lastClickAt<=SystemInformation.DoubleClickTime&&Math.Abs(clickPoint.X-lastClickPoint.X)<=SystemInformation.DoubleClickSize.Width&&Math.Abs(clickPoint.Y-lastClickPoint.Y)<=SystemInformation.DoubleClickSize.Height){
                    lastClickAt=-1;pendingClick=-1;ignoreClickUntil=clickTime+SystemInformation.DoubleClickTime;OpenChat("");
                }else{
                    lastClickAt=clickTime;lastClickPoint=clickPoint;
                    if(cu)pendingClick=clickTime+SystemInformation.DoubleClickTime;
                    else if(!IsVoiceListeningActive() && (expressionName=="neutral" || expressionName=="happy")){
                        expressionId="local-tap-"+clickTime;
                        TransitionExpression("happy",UtcMillis()+5500,true);
                        Render();
                    }
                }
            }
            else if(cu)Toggle();
        }
        WriteStatus();
    }
    protected override void OnMouseCaptureChanged(EventArgs e) { base.OnMouseCaptureChanged(e); if (!Capture) { pressed=false; if (exitStarted<0) stretchX.Target=stretchY.Target=1; } }
    protected override void OnMouseDoubleClick(MouseEventArgs e) {
        base.OnMouseDoubleClick(e);
        if(e.Button==MouseButtons.Left&&companion&&!dragged&&clock.ElapsedMilliseconds>=ignoreClickUntil){lastClickAt=-1;pendingClick=-1;ignoreClickUntil=clock.ElapsedMilliseconds+SystemInformation.DoubleClickTime;OpenChat("");}
    }
    private void OpenChat(string threadId) {
        PetFiles.WriteJson(Path.Combine(config.directory,"open-chat.json"),new{id=Guid.NewGuid().ToString(),threadId=threadId,at=DateTime.UtcNow.ToString("o")});
        WakeDsh();
    }
    private void WakeDsh() {
        if(String.IsNullOrEmpty(config.dshExe)||!File.Exists(config.dshExe))return;
        // Always ask the verified single-instance owner to show/recreate its primary window.
        // A hidden Electron window can otherwise be mistaken for a successful activation.
        try{var launch=new ProcessStartInfo(config.dshExe){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(config.dshExe)};launch.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");launch.EnvironmentVariables.Remove("NODE_OPTIONS");Process.Start(launch);}catch(Exception ex){settingsError=ex.Message;}
        // User input belongs to this process even though the pet never activates.
        // Restore only the verified DSH owner, before using its single-instance fallback.
        foreach(var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(config.dshExe)))using(process)try{
            IntPtr window=process.MainWindowHandle;
            if(window==IntPtr.Zero||!PetNative.IsWindowVisible(window)||!String.Equals(process.MainModule.FileName,config.dshExe,StringComparison.OrdinalIgnoreCase))continue;
            if(PetNative.IsIconic(window))PetNative.ShowWindow(window,9);
            if(PetNative.SetForegroundWindow(window))return;
        }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
    }
    private void PollCompanion() {
        try {
            string mode=Path.Combine(config.directory,"mode.json");
            if(File.Exists(mode)){
                var data=PetFiles.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(mode));
                bool previousCu=cu;companion=data.ContainsKey("companion")&&(bool)data["companion"];cu=!data.ContainsKey("cu")||(bool)data["cu"];
                if(previousCu!=cu)Render();
                if(data.ContainsKey("dshExe"))config.dshExe=Convert.ToString(data["dshExe"]);
                bubbleDark=data.ContainsKey("bubbleDark")&&(bool)data["bubbleDark"];
                string nextLocale=data.ContainsKey("locale")&&string.Equals(Convert.ToString(data["locale"]),"en",StringComparison.OrdinalIgnoreCase)?"en":"zh";
                petLocale=nextLocale;
                if(bubble!=null){bubble.SetTheme(bubbleDark);bubble.SetLocale(petLocale);}
                if(dshMenu!=null){dshMenu.SetTheme(bubbleDark);dshMenu.SetLocale(petLocale);}
                if(fallbackInput!=null){fallbackInput.ApplyTheme(bubbleDark);fallbackInput.SetLocale(petLocale);}
                if(viewer!=null){viewer.SetLocale(petLocale);}
                readerUntil=data.ContainsKey("readerUntil")?Convert.ToInt64(data["readerUntil"]):0;
                if(!cu&&viewer!=null&&viewerOpening)Collapse();
                if(data.ContainsKey("expression") && data["expression"] is Dictionary<string,object>){
                    var expr=(Dictionary<string,object>)data["expression"];
                    string nextName=expr.ContainsKey("name")?Convert.ToString(expr["name"]):"neutral";
                    string nextId=expr.ContainsKey("id")?Convert.ToString(expr["id"]):"";
                    long nextExp=expr.ContainsKey("expiresAt")?Convert.ToInt64(expr["expiresAt"]):0;
                    if(nextName!="thinking"&&nextName!="idea"&&nextName!="happy"&&nextName!="confused"&&nextName!="working"&&nextName!="listening") nextName="neutral";
                    if(nextId!=lastRemoteExpressionId){
                        lastRemoteExpressionId=nextId;
                        expressionId=nextId;
                        if(nextExp>0 && UtcMillis()>=nextExp){ nextName="neutral"; nextExp=0; }
                        remoteExpressionName=nextName;
                        remoteExpressionExpiresUtc=nextExp;
                        if(!IsVoiceListeningActive() || nextName=="listening"){
                            bool shouldPop=nextName=="idea" || nextName=="happy" || nextName=="confused" || nextName=="listening";
                            TransitionExpression(nextName,nextExp,shouldPop);
                            Render();
                        }
                    }
                }
                if(data.ContainsKey("voice") && data["voice"] is Dictionary<string,object>){
                    var v=(Dictionary<string,object>)data["voice"];
                    int rev=v.ContainsKey("rev")?Convert.ToInt32(v["rev"]):0;
                    if(rev>lastRemoteVoiceRev){
                        lastRemoteVoiceRev=rev;
                        bool nextActive=v.ContainsKey("active")&&Convert.ToBoolean(v["active"]);
                        string nextPhase=v.ContainsKey("phase")?Convert.ToString(v["phase"]):(nextActive?"recording":"idle");
                        string nextSid=v.ContainsKey("sessionId")?Convert.ToString(v["sessionId"]):"";
                        string nextSrc=v.ContainsKey("source")?Convert.ToString(v["source"]):"";
                        remoteVoiceActive=nextActive;
                        if(nextActive){
                            if(nextSrc=="pet-native" && (voiceRecorder==null || !voiceRecorder.IsRecording)){
                                StartGlobalVoice("host",nextSid,rev);
                            }else{
                                SyncListeningExpression(true);
                                PushCapsuleVoiceState("recording","");
                                Render();
                            }
                        }else{
                            if(voiceRecorder!=null && voiceRecorder.IsRecording){
                                StopGlobalVoice("host",rev);
                            }else{
                                SyncListeningExpression(false);
                                PushCapsuleVoiceState(nextPhase=="transcribing"?"transcribing":"idle","");
                                Render();
                            }
                        }
                    }
                }
                if(data.ContainsKey("draft") && data["draft"] is Dictionary<string,object>){
                    var d=(Dictionary<string,object>)data["draft"];
                    int rev=d.ContainsKey("rev")?Convert.ToInt32(d["rev"]):0;
                    if(rev>lastRemoteDraftRev){
                        lastRemoteDraftRev=rev;
                        string nextDraft=d.ContainsKey("text")?Convert.ToString(d["text"]):"";
                        string nextSrc=d.ContainsKey("source")?Convert.ToString(d["source"]):"";
                        sharedDraftText=nextDraft??"";
                        if(nextSrc!="pet")PushCapsuleDraft(sharedDraftText,rev);
                    }
                }
            }
            if(bubble!=null&&(!companion||ReaderFocused()||UtcMillis()>=bubble.Expires))bubble.Hide();
            if(!companion)return;
            string file=Path.Combine(config.directory,"notifications.json");if(!File.Exists(file))return;
            var items=PetFiles.Json.Deserialize<List<Dictionary<string,object>>>(File.ReadAllText(file));
            foreach(var item in items){string id=Convert.ToString(item["id"]);if(!shownNotices.Add(id))continue;
                if(ReaderFocused())continue;
                noticeThread=item.ContainsKey("threadId")?Convert.ToString(item["threadId"]):"";
                if(bubble==null){bubble=new DesktopBubble();bubble.OpenChat=()=>OpenChat(bubbleThread);}bubble.SetTheme(bubbleDark);bubble.SetLocale(petLocale);bubbleId=id;bubbleThread=noticeThread;bubble.Present(Convert.ToString(item.ContainsKey("bubble")?item["bubble"]:item["text"]),Bounds,currentDpi,UtcMillis());
                // NewMate delivery is exclusively the shared desktop bubble.
                PetFiles.WriteJson(Path.Combine(config.directory,"notification-ack.json"),new{id=id,submitted=false,bubble=true,notifications=hostNotices,at=DateTime.UtcNow.ToString("o")});
            }
        }catch(IOException){}catch(ArgumentException){}catch(InvalidOperationException){}
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg==0x02E0 && body!=null) { BuildBody((int)(m.WParam.ToInt64()&0xffff)); KeepVisible(); }
        base.WndProc(ref m);
        // A DPI change rebuilds the body and resizes the window, and a layered window keeps
        // no valid surface across that resize. Re-present once the base handler has applied
        // the new bounds, so an idle companion pet cannot be left showing a stale surface.
        if (m.Msg==0x02E0) Render();
    }
    private void KeepVisible() {
        Rectangle r=Screen.FromRectangle(Bounds).WorkingArea;
        Location=new Point(Math.Max(r.Left,Math.Min(Left,r.Right-Width)),Math.Max(r.Top,Math.Min(Top,r.Bottom-Height)));
    }
    private void Toggle() {
        if (exitStarted>=0) return;
        if (viewer!=null) {
            if (viewerOpening) Collapse();
            else { viewerOpening=true; reveal.Target=1; }
        }
        else Expand();
    }
    private void Expand() {
        bool reused=cachedViewer!=null;viewer=cachedViewer??new DesktopViewer(config);cachedViewer=null;viewer.Collapse=Collapse;
        viewer.FullBounds=Screen.FromRectangle(Bounds).Bounds;
        viewer.Anchor=new Point(Left+Width/2,Top+Height-padding-body.Height/2);
        reveal.Value=reveal.Velocity=0; reveal.Target=1; viewerOpening=true;
        viewer.InitialScale=Math.Max(.01,Math.Min(.8,body.Width/(double)viewer.FullBounds.Width));
        viewer.BeginPresentation();
        if(!reused)viewer.FormClosing+=delegate(object sender, FormClosingEventArgs e) { if (expanded) { e.Cancel=true; Collapse(); } };
        expanded=true; anyExpanded=true; lastFrame=DateTime.MinValue; frameCount=0; captureError="";
        // The pet is owned by the viewer, so it remains above it even on activation.
        Owner=viewer; viewer.Show(); viewer.Activate();
        StartCapture(); PetNative.Raise(Handle); Render();
    }
    private void Collapse() {
        if (viewer==null) return;
        // If the pet was dragged or resized while open, return to its new anchor.
        // Keep an in-flight anchor when reversing so the rectangle never jumps.
        if (reveal.Value>=0.999) viewer.Anchor=new Point(Left+Width/2,Top+Height-padding-body.Height/2);
        viewerOpening=false; reveal.Target=0;
    }
    private void FinishCollapse() {
        expanded=false; Owner=null; StopCapture();
        if(viewer!=null){var old=viewer;viewer=null;old.Hide();old.ClearFrame();if(old.Ready&&exitStarted<0)cachedViewer=old;else old.Dispose();}
        anyExpanded=PetNative.AnyViewer();
        Render(); WriteStatus();
    }
    private void BeginExit() {
        if (exitStarted>=0) return;
        exitStarted=clock.ElapsedMilliseconds; pressed=false; Capture=false;
        CancelGlobalVoiceRecorder();
        if(dshMenu!=null)dshMenu.DismissImmediate();
        if(fallbackInput!=null)fallbackInput.Dismiss();
        stretchX.Target=1.08; stretchY.Target=0.88;
        Collapse(); StopCapture(); WriteStatus();
    }
    protected override void OnFormClosing(FormClosingEventArgs e) {
        if (!allowClose) { e.Cancel=true; BeginExit(); }
        base.OnFormClosing(e);
    }
    private void StartCapture() {
        try {
            string frame=Path.Combine(config.directory,"frame.png");
            if (File.Exists(frame)) File.Delete(frame);
            var info=new ProcessStartInfo(Application.ExecutablePath,"--capture \""+configPath+"\" "+Process.GetCurrentProcess().Id);
            info.UseShellExecute=false; info.CreateNoWindow=true; info.WindowStyle=ProcessWindowStyle.Hidden;
            capture=Process.Start(info); captureStarted=DateTime.UtcNow;
        } catch (Exception ex) { captureError=ex.Message; retryAfter=DateTime.UtcNow.AddSeconds(2); }
    }
    private void StopCapture() {
        if (capture==null) return;
        try { if (!capture.HasExited) { capture.Kill(); capture.WaitForExit(500); } } catch { }
        capture.Dispose(); capture=null;
    }
    private void PollCapture() {
        if (!expanded || viewer==null || exitStarted>=0 || !viewerOpening) return;
        if (capture==null) { if (DateTime.UtcNow>=retryAfter) StartCapture(); return; }
        string frame=Path.Combine(config.directory,"frame.png");
        DateTime written=File.GetLastWriteTimeUtc(frame);
        if (File.Exists(frame) && written>lastFrame) {
            try {
                viewer.SetFrameFile(frame,written);
                lastFrame=written; frameCount++; captureError=""; viewer.Message=""; viewer.SetProgress(reveal.Value);
                try {
                    var facts=PetFiles.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(config.directory,"capture.json")));
                    if (Convert.ToInt32(facts["failed"])>0) viewer.Message=IsEn()?"Some windows cannot be displayed temporarily":"部分窗口暂时无法显示";
                } catch (IOException) { } catch (ArgumentException) { }
            } catch (IOException) { } catch (ArgumentException) { }
        }
        DateTime latest=lastFrame>captureStarted ? lastFrame : captureStarted;
        if (capture.HasExited || (DateTime.UtcNow-latest).TotalSeconds>3) {
            captureError=IsEn()?"Virtual desktop preview unavailable, retrying...":"虚拟桌面画面暂不可用，正在重试";
            viewer.ClearFrame();
            viewer.Message=captureError; viewer.Invalidate();
            StopCapture(); retryAfter=DateTime.UtcNow.AddSeconds(2);
        }
    }
    private void Tick(object sender, EventArgs e) {
        long nowTime=clock.ElapsedMilliseconds;
        if(nowTime-lastSettingsPoll>=200){
            lastSettingsPoll=nowTime;
            PollCompanion();
            string transferMotion=Path.Combine(config.directory,"transfer-motion");
            if(exitStarted<0&&File.Exists(transferMotion))try{string direction=File.ReadAllText(transferMotion);File.Delete(transferMotion);stretchX.Target=stretchY.Target=1;stretchX.Velocity+=direction=="in"?-4:4;stretchY.Velocity+=direction=="in"?4:-4;}catch(IOException){}
            if (File.Exists(Path.Combine(config.directory,"stop")) || !PetFiles.Alive(config.ownerPid,ownerIdentity)) BeginExit();
            if(!String.IsNullOrEmpty(config.settingsPath) && File.Exists(config.settingsPath) && File.GetLastWriteTimeUtc(config.settingsPath)!=settingsStamp){
                double oldScale=sizeMultiplier;LoadScale();double next=sizeMultiplier;sizeMultiplier=oldScale;ApplyScale(next,false);
            }
        }
        if(pendingClick>=0&&nowTime>=pendingClick){pendingClick=-1;if(cu)Toggle();}
        double dt=Math.Max(0.001,Math.Min(0.064,(nowTime-previousTick)/1000.0)); previousTick=nowTime;
        if (exitStarted>=0 && nowTime-exitStarted>90) { stretchX.Target=0.04; stretchY.Target=0.02; }
        stretchX.Step(dt,23,exitStarted<0 ? 0.58 : 0.8); stretchY.Step(dt,25,exitStarted<0 ? 0.58 : 0.8);
        if (trimCanvas && !stretchX.Moving && !stretchY.Moving) {
            double anchorX=Left+Width/2.0; int anchorY=Top+Height-padding;
            Size=new Size(body.Width+padding*2,body.Height+topPadding+padding);
            Location=new Point((int)Math.Round(anchorX-Width/2.0),anchorY-Height+padding);
            trimCanvas=false; KeepVisible(); Render();
        }
        if (expressionName!="neutral" && expressionExpiresUtc>0 && UtcMillis()>=expressionExpiresUtc) {
            TransitionExpression("neutral",0,false); Render();
        }
        if (prevExpressionName!="neutral" && nowTime-prevExpressionFadeStart>=prevExpressionFadeMs) {
            prevExpressionName="neutral";
        }
        if (viewer!=null) {
            if (viewer.Ready && viewer.Primed && reveal.Moving) { reveal.Step(dt,22,1); viewer.SetProgress(reveal.Value); }
            if (!viewerOpening && !reveal.Moving) FinishCollapse();
        }
        bool exprActive=expressionName!="neutral" || prevExpressionName!="neutral";
        bool moving=stretchX.Moving || stretchY.Moving || (viewer!=null && reveal.Moving) || exitStarted>=0;
        if (moving || (cu&&!anyExpanded) || exprActive) Render();
        if (exitStarted>=0 && nowTime-exitStarted>=650 && viewer==null) { allowClose=true; Close(); return; }
        if (nowTime-lastStatus>=250) {
            bool now=PetNative.AnyViewer();
            if (now!=anyExpanded) { anyExpanded=now; Render(); }
            WriteStatus(); lastStatus=clock.ElapsedMilliseconds;
        }
        PollCapture();
        if(bubble!=null&&bubble.Visible)bubble.PositionAbove(Bounds);
        if (clock.ElapsedMilliseconds-lastRaise>=1000) {
            if (viewer!=null) PetNative.Raise(viewer.Handle);
            PetNative.Raise(Handle); lastRaise=clock.ElapsedMilliseconds;
            if(bubble!=null&&bubble.Visible)PetNative.Raise(bubble.Handle);
            if(dshMenu!=null && dshMenu.Open)PetNative.Raise(dshMenu.Handle);
            if(fallbackInput!=null && fallbackInput.Open)PetNative.Raise(fallbackInput.Handle);
            if (!pressed) KeepVisible();
            // Nothing presents a layered window while the pet is at rest, so a single bad
            // surface would stay on screen for as long as the pet stays idle
            // (measured: an opaque white rect persisting for minutes). Re-present from the
            // untouched source pixels on the same one-second cadence.
            Render();
        }
    }
    private void Render() {
        if(!IsHandleCreated || body==null)return;
        if(surface==null || surface.Bitmap.Width!=Width || surface.Bitmap.Height!=Height){if(surface!=null)surface.Dispose();surface=new PetSurface(Width,Height);}
        Buffer.BlockCopy(basePixels,0,paintPixels,0,basePixels.Length);
        if(cu&&!anyExpanded){double time=4*Math.PI*clock.Elapsed.TotalMilliseconds/3000,cos=Math.Cos(time),sin=Math.Sin(time);
            for(int i=0;i<outline.Count;i++){int offset=outline[i].Y*pixelStride+outline[i].X*4;byte value=(byte)Math.Round(127.5*(1-outlineCos[i]*cos-outlineSin[i]*sin));paintPixels[offset]=paintPixels[offset+1]=paintPixels[offset+2]=value;paintPixels[offset+3]=255;}
        }
        var bits=painted.LockBits(new Rectangle(Point.Empty,painted.Size),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
        try{Marshal.Copy(paintPixels,0,bits.Scan0,paintPixels.Length);}finally{painted.UnlockBits(bits);}
        double sx=Math.Max(.01,stretchX.Value),sy=Math.Max(.01,stretchY.Value);float w=(float)(body.Width*sx),h=(float)(body.Height*sy);
        Compose(w,h);
        var location=new PetNative.Point(Left,Top);var origin=new PetNative.Point(0,0);
        double alpha=exitStarted<0?Math.Min(1,(clock.ElapsedMilliseconds-appearedAt)/180.0):Math.Max(0,1-(clock.ElapsedMilliseconds-exitStarted-90)/470.0);
        var size=new PetNative.Size(Width,Height);var blend=new PetNative.Blend{Alpha=(byte)Math.Round(Math.Max(0,Math.Min(1,alpha))*255),Format=1};
        // A layered window that refuses its surface is not repaired by resending the same
        // device context. Rebuild the surface once and present again, then report.
        if(!PetNative.UpdateLayeredWindow(Handle,IntPtr.Zero,ref location,ref size,surface.DC,ref origin,0,ref blend,2)){
            int error=Marshal.GetLastWin32Error();
            surface.Dispose();surface=new PetSurface(Width,Height);Compose(w,h);
            if(!PetNative.UpdateLayeredWindow(Handle,IntPtr.Zero,ref location,ref size,surface.DC,ref origin,0,ref blend,2))throw new System.ComponentModel.Win32Exception(error);
        }
    }
    private void Compose(float w,float h) {
        var g=surface.Graphics;
        g.Clear(Color.Transparent);
        float sx0=(Width-w)/2f, sy0=(float)(Height-padding)-h;
        g.DrawImage(painted,new RectangleF(sx0,sy0,w,h));
        if((expressionName!="neutral" || prevExpressionName!="neutral") && body!=null && body.Width>0 && body.Height>0){
            float mx=w*bodyMargin/(float)body.Width, my=h*bodyMargin/(float)body.Height;
            var sr=new RectangleF(sx0+mx,sy0+my,Math.Max(1f,w-2f*mx),Math.Max(1f,h-2f*my));
            long nowTime=clock.ElapsedMilliseconds;
            if(prevExpressionName!="neutral"){
                double fadeT=Math.Min(1.0,Math.Max(0.0,(nowTime-prevExpressionFadeStart)/(double)prevExpressionFadeMs));
                float outAlpha=(float)(1.0-EaseInOutCubic(fadeT));
                bool drawPrevFace=(expressionName=="neutral") || (fadeT<0.45);
                if(outAlpha>0.01f){
                    DrawExpression(g,sr,prevExpressionName,prevExpressionElapsed+(nowTime-prevExpressionFadeStart)/1000.0,outAlpha,true,drawPrevFace);
                }
            }
            if(expressionName!="neutral"){
                DrawExpression(g,sr,expressionName,(nowTime-expressionStartedAt)/1000.0,1.0f,false,true);
            }
        }
        g.Flush(FlushIntention.Sync);
    }
    private static GraphicsPath RoundedRectPath(RectangleF r,float radius){
        float d=Math.Min(radius*2f,Math.Min(r.Width,r.Height));
        var path=new GraphicsPath();
        if(d<=0.5f){path.AddRectangle(r);return path;}
        path.AddArc(r.X,r.Y,d,d,180,90);
        path.AddArc(r.Right-d,r.Y,d,d,270,90);
        path.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);
        path.AddArc(r.X,r.Bottom-d,d,d,90,90);
        path.CloseFigure();
        return path;
    }
    private static void DrawSparkle(Graphics g,float cx,float cy,float r,Color fill,Color outline,float penW){
        float inner=r*0.30f;
        var pts=new PointF[]{
            new PointF(cx,cy-r),new PointF(cx+inner,cy-inner),
            new PointF(cx+r,cy),new PointF(cx+inner,cy+inner),
            new PointF(cx,cy+r),new PointF(cx-inner,cy+inner),
            new PointF(cx-r,cy),new PointF(cx-inner,cy-inner)
        };
        using(var b=new SolidBrush(fill))using(var p=new Pen(outline,Math.Max(1f,penW)){LineJoin=LineJoin.Round}){
            g.FillPolygon(b,pts);
            if(penW>0f)g.DrawPolygon(p,pts);
        }
    }
    private void DrawExpression(Graphics g,RectangleF sr,string exprName,double t,float alpha,bool exiting,bool drawFace){
        var prevSmooth=g.SmoothingMode;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        try{
            float baseAlpha=Math.Max(0f,Math.Min(1f,alpha));
            if(baseAlpha<=0.01f)return;
            float faceAlpha=exiting ? baseAlpha : (float)EaseOutCubic(t/0.24)*baseAlpha;
            float badgeAlpha=exiting ? baseAlpha : (float)EaseOutCubic(t/0.24)*baseAlpha;
            var cream=WithAlpha(Color.FromArgb(255,253,252,248),badgeAlpha);
            var eyeCream=WithAlpha(Color.FromArgb(255,253,252,248),faceAlpha);
            var faceFill=WithAlpha(Color.FromArgb(255,252,249,245),faceAlpha);
            var faceInk=WithAlpha(Color.FromArgb(255,30,32,39),faceAlpha);
            var ink=WithAlpha(Color.FromArgb(255,30,32,39),badgeAlpha);
            var blush=WithAlpha(Color.FromArgb(145,255,142,148),faceAlpha);
            var gold=WithAlpha(Color.FromArgb(255,255,216,64),badgeAlpha);
            var goldLight=WithAlpha(Color.FromArgb(255,255,248,196),badgeAlpha);
            var goldRay=WithAlpha(Color.FromArgb(255,246,176,28),badgeAlpha);
            var blue=WithAlpha(Color.FromArgb(255,74,132,244),badgeAlpha);
            var coral=WithAlpha(Color.FromArgb(255,255,126,148),badgeAlpha);
            var boltColor=WithAlpha(Color.FromArgb(255,255,186,42),badgeAlpha);
            var filamentColor=WithAlpha(Color.FromArgb(220,164,96,12),badgeAlpha);
            var capMetal=WithAlpha(Color.FromArgb(255,212,218,228),badgeAlpha);

            float strokeW=Math.Max(1.6f,sr.Width*0.036f);
            var lEye=new RectangleF(sr.X+sr.Width*0.1421f,sr.Y+sr.Height*0.4000f,sr.Width*0.1632f,sr.Height*0.3521f);
            var rEye=new RectangleF(sr.X+sr.Width*0.4697f,sr.Y+sr.Height*0.4017f,sr.Width*0.1698f,sr.Height*0.3636f);
            var lCover=new RectangleF(sr.X+sr.Width*0.125f,sr.Y+sr.Height*0.378f,sr.Width*0.195f,sr.Height*0.398f);
            var rCover=new RectangleF(sr.X+sr.Width*0.453f,sr.Y+sr.Height*0.378f,sr.Width*0.204f,sr.Height*0.408f);

            float popScale;
            float verticalOffset;
            if(exiting){
                popScale=0.80f+0.20f*baseAlpha;
                verticalOffset=-(1.0f-baseAlpha)*topPadding*0.08f;
            }else{
                double popT=Math.Min(1.0,Math.Max(0.0,t/0.38));
                double popU=popT-1.0;
                popScale=(float)Math.Max(0.35,1.0+1.70*popU*popU*popU+0.70*popU*popU);
                verticalOffset=(float)((1.0-EaseOutCubic(t/0.34))*topPadding*0.14);
            }
            float bob=(float)(Math.Sin(t*2.6)*topPadding*0.04);
            float bx=sr.X+sr.Width*0.39f;
            float by=sr.Y-topPadding*0.48f+bob+verticalOffset;
            float uSize=Math.Max(10f,topPadding*0.64f)*popScale;

            if(exprName=="thinking"){
                if(drawFace && faceAlpha>0.01f){
                    using(var faceBrush=new SolidBrush(faceFill))using(var creamBrush=new SolidBrush(eyeCream))using(var inkBrush=new SolidBrush(faceInk)){
                        g.FillRectangle(faceBrush,lCover);
                        g.FillRectangle(faceBrush,rCover);
                        float dx=sr.Width*0.022f, dy=-sr.Height*0.042f;
                        var le=new RectangleF(lEye.X+dx+lEye.Width*0.08f,lEye.Y+dy+lEye.Height*0.09f,lEye.Width*0.84f,lEye.Height*0.82f);
                        var re=new RectangleF(rEye.X+dx+rEye.Width*0.08f,rEye.Y+dy+rEye.Height*0.09f,rEye.Width*0.84f,rEye.Height*0.82f);
                        g.FillEllipse(inkBrush,le);
                        g.FillEllipse(inkBrush,re);
                        g.FillEllipse(creamBrush,le.X+le.Width*0.50f,le.Y+le.Height*0.12f,le.Width*0.33f,le.Height*0.31f);
                        g.FillEllipse(creamBrush,re.X+re.Width*0.50f,re.Y+re.Height*0.12f,re.Width*0.33f,re.Height*0.31f);
                    }
                }
                float pw=uSize*1.62f, ph=uSize*0.76f;
                var pill=new RectangleF(bx-pw*0.5f,sr.Y-topPadding*0.86f+bob+verticalOffset,pw,ph);
                using(var creamBrush=new SolidBrush(cream))using(var inkBrush=new SolidBrush(ink))using(var pen=new Pen(ink,Math.Max(1.4f,strokeW*0.76f)))using(var path=RoundedRectPath(pill,ph*0.46f)){
                    float d1=uSize*0.17f, d2=uSize*0.105f;
                    var dot1=new RectangleF(bx-d1*0.65f,pill.Bottom+uSize*0.06f,d1,d1);
                    var dot2=new RectangleF(bx-d2*1.15f,dot1.Bottom+uSize*0.06f,d2,d2);
                    g.FillEllipse(creamBrush,dot2); g.DrawEllipse(pen,dot2);
                    g.FillEllipse(creamBrush,dot1); g.DrawEllipse(pen,dot1);
                    g.FillPath(creamBrush,path); g.DrawPath(pen,path);
                    float dotR=Math.Max(1.6f,ph*0.115f);
                    for(int i=0;i<3;i++){
                        float cx=pill.X+pw*(0.28f+i*0.22f);
                        float jump=(float)(Math.Max(0.0,Math.Sin(t*4.2-i*0.95))*ph*0.13);
                        float cy=pill.Y+ph*0.52f-jump;
                        g.FillEllipse(inkBrush,cx-dotR,cy-dotR,dotR*2f,dotR*2f);
                    }
                }
            } else if(exprName=="idea"){
                if(drawFace && faceAlpha>0.01f){
                    using(var blushBrush=new SolidBrush(blush)){
                        g.FillEllipse(blushBrush,lEye.X-sr.Width*0.02f,lEye.Bottom+sr.Height*0.01f,lEye.Width*0.85f,sr.Height*0.085f);
                        g.FillEllipse(blushBrush,rEye.X+rEye.Width*0.15f,rEye.Bottom+sr.Height*0.01f,rEye.Width*0.85f,sr.Height*0.085f);
                    }
                    DrawSparkle(g,lEye.X+lEye.Width*0.63f,lEye.Y+lEye.Height*0.27f,lEye.Width*0.25f,eyeCream,eyeCream,0f);
                    DrawSparkle(g,rEye.X+rEye.Width*0.63f,rEye.Y+rEye.Height*0.27f,rEye.Width*0.25f,eyeCream,eyeCream,0f);
                }

                float bulbR=uSize*0.38f;
                float cy=by-uSize*0.06f;
                float pulse=(float)(0.88+0.12*Math.Sin(t*4.4));
                float rayW=Math.Max(1.8f,strokeW*0.68f);
                using(var rayOutline=new Pen(ink,rayW+Math.Max(1.4f,strokeW*0.42f)){StartCap=LineCap.Round,EndCap=LineCap.Round})
                using(var rayPen=new Pen(goldRay,rayW){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                    double[] angles=new double[]{-150,-118,-90,-62,-30};
                    for(int i=0;i<angles.Length;i++){
                        double rad=angles[i]*Math.PI/180.0;
                        float r0=bulbR*1.26f, r1=bulbR*(1.62f+0.12f*pulse);
                        float x0=bx+(float)(Math.Cos(rad)*r0), y0=cy+(float)(Math.Sin(rad)*r0);
                        float x1=bx+(float)(Math.Cos(rad)*r1), y1=cy+(float)(Math.Sin(rad)*r1);
                        g.DrawLine(rayOutline,x0,y0,x1,y1);
                        g.DrawLine(rayPen,x0,y0,x1,y1);
                    }
                }
                using(var bulbPath=new GraphicsPath()){
                    float neckTopY=cy+bulbR*0.64f, neckBotY=cy+bulbR*1.06f, neckHalf=bulbR*0.42f;
                    bulbPath.AddArc(bx-bulbR,cy-bulbR,bulbR*2f,bulbR*2f,145f,250f);
                    bulbPath.AddBezier(bx+bulbR*0.82f,cy+bulbR*0.57f,bx+bulbR*0.56f,neckTopY,bx+neckHalf,neckTopY+bulbR*0.18f,bx+neckHalf,neckBotY);
                    bulbPath.AddLine(bx+neckHalf,neckBotY,bx-neckHalf,neckBotY);
                    bulbPath.AddBezier(bx-neckHalf,neckBotY,bx-neckHalf,neckTopY+bulbR*0.18f,bx-bulbR*0.56f,neckTopY,bx-bulbR*0.82f,cy+bulbR*0.57f);
                    bulbPath.CloseFigure();
                    using(var glowBrush=new SolidBrush(gold))using(var shineBrush=new SolidBrush(goldLight))
                    using(var inkPen=new Pen(ink,Math.Max(1.5f,strokeW*0.78f)){LineJoin=LineJoin.Round})
                    using(var filPen=new Pen(filamentColor,Math.Max(1.2f,strokeW*0.44f)){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                        g.FillPath(glowBrush,bulbPath);
                        g.FillEllipse(shineBrush,bx-bulbR*0.66f,cy-bulbR*0.68f,bulbR*0.72f,bulbR*0.52f);
                        g.DrawArc(filPen,bx-bulbR*0.28f,cy-bulbR*0.18f,bulbR*0.56f,bulbR*0.60f,200f,140f);
                        g.DrawLine(filPen,bx-bulbR*0.18f,cy+bulbR*0.96f,bx-bulbR*0.24f,cy+bulbR*0.20f);
                        g.DrawLine(filPen,bx+bulbR*0.18f,cy+bulbR*0.96f,bx+bulbR*0.24f,cy+bulbR*0.20f);
                        g.DrawPath(inkPen,bulbPath);
                    }
                    var baseRect=new RectangleF(bx-neckHalf*0.94f,neckBotY-1f,neckHalf*1.88f,bulbR*0.42f);
                    using(var basePath=RoundedRectPath(baseRect,bulbR*0.15f))
                    using(var baseBrush=new SolidBrush(capMetal))
                    using(var inkPen=new Pen(ink,Math.Max(1.4f,strokeW*0.74f))){
                        g.FillPath(baseBrush,basePath);
                        g.DrawPath(inkPen,basePath);
                        g.DrawLine(inkPen,baseRect.X+2f,baseRect.Y+baseRect.Height*0.52f,baseRect.Right-2f,baseRect.Y+baseRect.Height*0.52f);
                    }
                }
            } else if(exprName=="happy"){
                if(drawFace && faceAlpha>0.01f){
                    using(var faceBrush=new SolidBrush(faceFill))using(var blushBrush=new SolidBrush(blush))
                    using(var eyePen=new Pen(faceInk,Math.Max(2.2f,strokeW*1.12f)){StartCap=LineCap.Round,EndCap=LineCap.Round})
                    using(var mouthPen=new Pen(faceInk,Math.Max(1.5f,strokeW*0.76f)){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                        g.FillRectangle(faceBrush,lCover);
                        g.FillRectangle(faceBrush,rCover);
                        float ly=lEye.Y+lEye.Height*0.50f, ry=rEye.Y+rEye.Height*0.50f;
                        float lLift=lEye.Height*0.36f, rLift=rEye.Height*0.36f;
                        g.DrawBezier(eyePen,lEye.X+lEye.Width*0.02f,ly+lLift*0.30f,lEye.X+lEye.Width*0.28f,ly-lLift,lEye.X+lEye.Width*0.72f,ly-lLift,lEye.Right-lEye.Width*0.02f,ly+lLift*0.30f);
                        g.DrawBezier(eyePen,rEye.X+rEye.Width*0.02f,ry+rLift*0.30f,rEye.X+rEye.Width*0.28f,ry-rLift,rEye.X+rEye.Width*0.72f,ry-rLift,rEye.Right-rEye.Width*0.02f,ry+rLift*0.30f);
                        g.FillEllipse(blushBrush,lEye.X-sr.Width*0.025f,lEye.Bottom-sr.Height*0.08f,lEye.Width*0.92f,sr.Height*0.095f);
                        g.FillEllipse(blushBrush,rEye.X+rEye.Width*0.10f,rEye.Bottom-sr.Height*0.08f,rEye.Width*0.92f,sr.Height*0.095f);
                        float mx=sr.X+sr.Width*0.388f, my=sr.Y+sr.Height*0.675f, mw=sr.Width*0.092f, mh=sr.Height*0.075f;
                        g.DrawBezier(mouthPen,mx-mw*0.5f,my,mx-mw*0.22f,my+mh,mx+mw*0.22f,my+mh,mx+mw*0.5f,my);
                    }
                }
                float p1=(float)(0.86+0.16*Math.Sin(t*4.4));
                float p2=(float)(0.86+0.16*Math.Sin(t*4.4+1.7));
                float p3=(float)(0.86+0.16*Math.Sin(t*4.4+3.2));
                DrawSparkle(g,bx-uSize*0.04f,by+uSize*0.04f,uSize*0.34f*p1,gold,ink,Math.Max(1.2f,strokeW*0.48f));
                DrawSparkle(g,bx-uSize*0.56f,by+uSize*0.20f,uSize*0.20f*p2,coral,ink,Math.Max(1.0f,strokeW*0.42f));
                DrawSparkle(g,bx+uSize*0.48f,by-uSize*0.10f,uSize*0.22f*p3,goldLight,ink,Math.Max(1.0f,strokeW*0.42f));
            } else if(exprName=="confused"){
                if(drawFace && faceAlpha>0.01f){
                    using(var faceBrush=new SolidBrush(faceFill))using(var creamBrush=new SolidBrush(eyeCream))using(var inkBrush=new SolidBrush(faceInk))
                    using(var browPen=new Pen(faceInk,Math.Max(1.6f,strokeW*0.80f)){StartCap=LineCap.Round,EndCap=LineCap.Round})
                    using(var mouthPen=new Pen(faceInk,Math.Max(1.4f,strokeW*0.72f))){
                        g.FillRectangle(faceBrush,lCover);
                        g.FillRectangle(faceBrush,rCover);
                        var le=new RectangleF(lEye.X-lEye.Width*0.03f,lEye.Y-lEye.Height*0.02f,lEye.Width*1.04f,lEye.Height*1.02f);
                        var re=new RectangleF(rEye.X+rEye.Width*0.08f,rEye.Y+rEye.Height*0.18f,rEye.Width*0.88f,rEye.Height*0.66f);
                        g.FillEllipse(inkBrush,le);
                        g.FillEllipse(inkBrush,re);
                        g.FillEllipse(creamBrush,le.X+le.Width*0.52f,le.Y+le.Height*0.14f,le.Width*0.32f,le.Height*0.30f);
                        g.FillEllipse(creamBrush,re.X+re.Width*0.50f,re.Y+re.Height*0.14f,re.Width*0.32f,re.Height*0.32f);
                        g.DrawLine(browPen,re.X,re.Y-sr.Height*0.055f,re.Right,re.Y-sr.Height*0.015f);
                        float mx=sr.X+sr.Width*0.392f, my=sr.Y+sr.Height*0.715f, mr=Math.Max(2.0f,sr.Width*0.024f);
                        g.DrawEllipse(mouthPen,mx-mr,my-mr,mr*2f,mr*2.15f);
                    }
                }
                var state=g.Save();
                try{
                    g.TranslateTransform(bx,by);
                    g.RotateTransform((float)(Math.Sin(t*2.8)*6.5));
                    float badgeR=uSize*0.49f;
                    var badge=new RectangleF(-badgeR,-badgeR,badgeR*2f,badgeR*2f);
                    using(var creamBrush=new SolidBrush(cream))using(var inkPen=new Pen(ink,Math.Max(1.5f,strokeW*0.76f))){
                        g.FillEllipse(creamBrush,badge);
                        g.DrawEllipse(inkPen,badge);
                    }
                    float qw=uSize*0.36f, qh=uSize*0.50f;
                    using(var qPath=new GraphicsPath())
                    using(var qOutline=new Pen(ink,Math.Max(2.8f,strokeW*1.28f)){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round})
                    using(var qPen=new Pen(blue,Math.Max(1.8f,strokeW*0.86f)){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round})
                    using(var blueBrush=new SolidBrush(blue))using(var inkBrush=new SolidBrush(ink)){
                        qPath.AddArc(-qw*0.48f,-qh*0.52f,qw*0.96f,qw*0.86f,195f,235f);
                        qPath.AddBezier(qw*0.44f,-qh*0.10f,qw*0.42f,qh*0.06f,0f,qh*0.04f,0f,qh*0.21f);
                        g.DrawPath(qOutline,qPath);
                        g.DrawPath(qPen,qPath);
                        float dotR=Math.Max(1.6f,uSize*0.075f);
                        float dotY=qh*0.38f;
                        g.FillEllipse(inkBrush,-dotR*1.35f,dotY-dotR*1.35f,dotR*2.7f,dotR*2.7f);
                        g.FillEllipse(blueBrush,-dotR,dotY-dotR,dotR*2f,dotR*2f);
                    }
                }finally{g.Restore(state);}
            } else if(exprName=="working"){
                if(drawFace && faceAlpha>0.01f){
                    using(var faceBrush=new SolidBrush(faceFill))using(var creamBrush=new SolidBrush(eyeCream))using(var inkBrush=new SolidBrush(faceInk))
                    using(var browPen=new Pen(faceInk,Math.Max(1.6f,strokeW*0.78f)){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                        g.FillRectangle(faceBrush,lCover);
                        g.FillRectangle(faceBrush,rCover);
                        var le=new RectangleF(lEye.X,lEye.Y+lEye.Height*0.14f,lEye.Width,lEye.Height*0.84f);
                        var re=new RectangleF(rEye.X,rEye.Y+rEye.Height*0.14f,rEye.Width,rEye.Height*0.84f);
                        g.FillEllipse(inkBrush,le);
                        g.FillEllipse(inkBrush,re);
                        g.FillRectangle(faceBrush,le.X-2f,le.Y-2f,le.Width+4f,le.Height*0.24f);
                        g.FillRectangle(faceBrush,re.X-2f,re.Y-2f,re.Width+4f,re.Height*0.24f);
                        g.FillEllipse(creamBrush,le.X+le.Width*0.54f,le.Y+le.Height*0.30f,le.Width*0.30f,le.Height*0.26f);
                        g.FillEllipse(creamBrush,re.X+re.Width*0.54f,re.Y+re.Height*0.30f,re.Width*0.30f,re.Height*0.26f);
                        g.DrawLine(browPen,le.X-le.Width*0.04f,le.Y-sr.Height*0.015f,le.Right+le.Width*0.02f,le.Y+sr.Height*0.045f);
                        g.DrawLine(browPen,re.X-re.Width*0.02f,re.Y+sr.Height*0.045f,re.Right+re.Width*0.04f,re.Y-sr.Height*0.015f);
                    }
                }
                float badgeR=uSize*0.47f*(float)(0.96+0.05*Math.Sin(t*4.8));
                var badge=new RectangleF(bx-badgeR,by-badgeR,badgeR*2f,badgeR*2f);
                using(var creamBrush=new SolidBrush(cream))using(var inkPen=new Pen(ink,Math.Max(1.5f,strokeW*0.76f))
                {LineJoin=LineJoin.Round})using(var boltBrush=new SolidBrush(boltColor))
                using(var boltPen=new Pen(ink,Math.Max(1.2f,strokeW*0.54f)){LineJoin=LineJoin.Round}){
                    g.FillEllipse(creamBrush,badge);
                    g.DrawEllipse(inkPen,badge);
                    float s=badgeR*0.64f;
                    var bolt=new PointF[]{
                        new PointF(bx+s*0.10f,by-s*0.92f),
                        new PointF(bx-s*0.52f,by+s*0.08f),
                        new PointF(bx-s*0.02f,by+s*0.08f),
                        new PointF(bx-s*0.18f,by+s*0.92f),
                        new PointF(bx+s*0.52f,by-s*0.10f),
                        new PointF(bx+s*0.02f,by-s*0.10f)
                    };
                    g.FillPolygon(boltBrush,bolt);
                    g.DrawPolygon(boltPen,bolt);
                }
            } else if(exprName=="listening"){
                if(drawFace && faceAlpha>0.01f){
                    using(var faceBrush=new SolidBrush(faceFill))using(var creamBrush=new SolidBrush(eyeCream))
                    using(var blushBrush=new SolidBrush(blush))using(var inkBrush=new SolidBrush(faceInk))
                    using(var mouthPen=new Pen(faceInk,Math.Max(1.4f,strokeW*0.74f)){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                        g.FillRectangle(faceBrush,lCover);
                        g.FillRectangle(faceBrush,rCover);
                        float dy=-sr.Height*0.025f;
                        var le=new RectangleF(lEye.X+lEye.Width*0.05f,lEye.Y+dy+lEye.Height*0.06f,lEye.Width*0.92f,lEye.Height*0.88f);
                        var re=new RectangleF(rEye.X+rEye.Width*0.04f,rEye.Y+dy+rEye.Height*0.06f,rEye.Width*0.92f,rEye.Height*0.88f);
                        g.FillEllipse(inkBrush,le);
                        g.FillEllipse(inkBrush,re);
                        g.FillEllipse(creamBrush,le.X+le.Width*0.50f,le.Y+le.Height*0.13f,le.Width*0.34f,le.Height*0.31f);
                        g.FillEllipse(creamBrush,re.X+re.Width*0.50f,re.Y+re.Height*0.13f,re.Width*0.34f,re.Height*0.31f);
                        g.FillEllipse(creamBrush,le.X+le.Width*0.24f,le.Y+le.Height*0.60f,le.Width*0.14f,le.Height*0.14f);
                        g.FillEllipse(creamBrush,re.X+re.Width*0.24f,re.Y+re.Height*0.60f,re.Width*0.14f,re.Height*0.14f);
                        g.FillEllipse(blushBrush,lEye.X-sr.Width*0.02f,lEye.Bottom-sr.Height*0.05f,lEye.Width*0.88f,sr.Height*0.09f);
                        g.FillEllipse(blushBrush,rEye.X+rEye.Width*0.12f,rEye.Bottom-sr.Height*0.05f,rEye.Width*0.88f,sr.Height*0.09f);
                        float mx=sr.X+sr.Width*0.388f, my=sr.Y+sr.Height*0.695f, mw=sr.Width*0.088f, mh=sr.Height*0.068f;
                        g.DrawBezier(mouthPen,mx-mw*0.5f,my,mx-mw*0.20f,my+mh,mx+mw*0.20f,my+mh,mx+mw*0.5f,my);
                    }
                }
                var micRed=WithAlpha(Color.FromArgb(255,239,68,68),badgeAlpha);
                var micHalo=WithAlpha(Color.FromArgb(62,239,68,68),badgeAlpha);
                float badgeR=Math.Min(uSize*0.44f,topPadding*0.33f);
                float cy=Math.Max(badgeR+5f,by-uSize*0.06f);
                float safeLeft=badgeR+6f, safeRight=Math.Max(safeLeft+1f,Width-badgeR-6f);
                float mCx=Math.Max(safeLeft,Math.Min(safeRight,bx));

                // Rising thought-bubble trail dots beneath main microphone bubble
                using(var creamBrush=new SolidBrush(cream))using(var dotPen=new Pen(ink,Math.Max(1.2f,strokeW*0.66f))){
                    float d1=uSize*0.145f, d2=uSize*0.095f;
                    float gapY1=(float)(Math.Sin(t*3.8)*uSize*0.02);
                    float gapY2=(float)(Math.Sin(t*3.8+1.1)*uSize*0.02);
                    var dot1=new RectangleF(mCx-d1*0.62f,cy+badgeR+uSize*0.04f+gapY1,d1,d1);
                    var dot2=new RectangleF(mCx-d2*1.12f,dot1.Bottom+uSize*0.04f+gapY2,d2,d2);
                    if(dot2.Bottom<Height-2f){ g.FillEllipse(creamBrush,dot2); g.DrawEllipse(dotPen,dot2); }
                    if(dot1.Bottom<Height-2f){ g.FillEllipse(creamBrush,dot1); g.DrawEllipse(dotPen,dot1); }
                }

                // Ambient rising mini vector bubbles flanking the microphone bubble (kept safely inside top canvas margin)
                float[] miniSide=new float[]{-1.22f,1.26f};
                float[] miniPhase=new float[]{0.0f,0.52f};
                for(int b=0;b<miniSide.Length;b++){
                    double cyc=(t*0.72+miniPhase[b])%1.0;
                    float bAlpha=(float)Math.Sin(Math.PI*cyc)*badgeAlpha*0.88f;
                    if(bAlpha>0.03f){
                        float mr=Math.Max(2.0f,uSize*(0.068f+(b==1?0.015f:0f)));
                        float mxPos=mCx+miniSide[b]*badgeR*(1.15f+(float)(cyc*0.18));
                        float myStart=cy+badgeR*0.25f;
                        float myEnd=Math.Max(mr+4f,cy-badgeR*0.92f);
                        float myPos=myStart+(myEnd-myStart)*(float)EaseOutCubic(cyc);
                        if(mxPos-mr>=3f && mxPos+mr<=Width-3f && myPos-mr>=3f){
                            using(var bFill=new SolidBrush(WithAlpha(Color.FromArgb(255,253,252,248),bAlpha)))
                            using(var bInk=new Pen(WithAlpha(Color.FromArgb(255,30,32,39),bAlpha),Math.Max(1.0f,strokeW*0.52f))){
                                g.FillEllipse(bFill,mxPos-mr,myPos-mr,mr*2f,mr*2f);
                                g.DrawEllipse(bInk,mxPos-mr,myPos-mr,mr*2f,mr*2f);
                            }
                        }
                    }
                }

                // Animated vector sound-wave arcs flanking the bubble
                for(int wv=0;wv<2;wv++){
                    float pulse=(float)(0.40+0.60*Math.Max(0.0,Math.Sin(t*5.2-wv*1.15)));
                    float wAlpha=badgeAlpha*pulse;
                    if(wAlpha>0.04f){
                        float wr=badgeR*(1.22f+wv*0.24f);
                        if(mCx-wr>=3f && mCx+wr<=Width-3f && cy-wr>=3f){
                            using(var wPen=new Pen(WithAlpha(Color.FromArgb(255,239,68,68),wAlpha),Math.Max(1.3f,strokeW*0.56f)){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                                g.DrawArc(wPen,mCx-wr,cy-wr,wr*2f,wr*2f,146f,68f);
                                g.DrawArc(wPen,mCx-wr,cy-wr,wr*2f,wr*2f,-34f,68f);
                            }
                        }
                    }
                }

                // Main bubble badge with crisp vector microphone icon
                var badge=new RectangleF(mCx-badgeR,cy-badgeR,badgeR*2f,badgeR*2f);
                using(var creamBrush=new SolidBrush(cream))using(var haloBrush=new SolidBrush(micHalo))
                using(var inkPen=new Pen(ink,Math.Max(1.4f,strokeW*0.74f)){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round}){
                    g.FillEllipse(creamBrush,badge);
                    float haloPulse=(float)(0.84+0.12*Math.Sin(t*5.2));
                    float hr=badgeR*haloPulse;
                    g.FillEllipse(haloBrush,mCx-hr,cy-hr,hr*2f,hr*2f);
                    g.DrawEllipse(inkPen,badge);

                    float mw=badgeR*0.52f, mh=badgeR*0.84f;
                    var micCap=new RectangleF(mCx-mw*0.5f,cy-badgeR*0.56f,mw,mh);
                    using(var capPath=RoundedRectPath(micCap,mw*0.48f))
                    using(var micBrush=new SolidBrush(micRed))
                    using(var micPen=new Pen(ink,Math.Max(1.2f,strokeW*0.54f)){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round}){
                        g.FillPath(micBrush,capPath);
                        g.DrawPath(micPen,capPath);
                        float cupW=badgeR*0.92f, cupH=badgeR*0.84f;
                        var cupRect=new RectangleF(mCx-cupW*0.5f,micCap.Y+mh*0.24f,cupW,cupH);
                        g.DrawArc(micPen,cupRect,10f,160f);
                        float stemTop=cupRect.Bottom;
                        float stemBot=cy+badgeR*0.66f;
                        g.DrawLine(micPen,mCx,stemTop,mCx,stemBot);
                        g.DrawLine(micPen,mCx-badgeR*0.30f,stemBot,mCx+badgeR*0.30f,stemBot);
                    }
                }
            }
        }finally{
            g.SmoothingMode=prevSmooth;
        }
    }
    private void WriteStatus() {
        try { PetFiles.WriteJson(Path.Combine(config.directory,"status.json"),new {
            kind="virtual-desktop-pet", pid=Process.GetCurrentProcess().Id, hwnd=Handle.ToInt64(),
            desktop=config.desktop, bounds=PetNative.Bounds(Bounds), expanded=expanded, outline_active=cu&&!anyExpanded, companion=companion,cu=cu,expression=expressionName,expression_id=expressionId,notification_count=notificationCount,
            bubble_dark=bubbleDark,bubble_visible=bubble!=null&&bubble.Visible,bubble_message_id=bubbleId,bubble_bounds=bubble!=null&&bubble.Visible?PetNative.Bounds(bubble.Bounds):null,reader_focused=ReaderFocused(),input_idle_ms=PetNative.InputIdleMillis(),user_desktop_active=PetNative.UserDesktopActive(),
            viewer_hwnd=viewer==null ? 0 : viewer.Handle.ToInt64(), viewer_bounds=viewer==null ? null : PetNative.Bounds(viewer.Bounds),
            viewer_transition=viewer==null ? "hidden" : (reveal.Moving ? (viewerOpening ? "opening" : "closing") : "open"),
            viewer_content_bounds=viewer==null ? null : PetNative.Bounds(viewer.ContentBounds),
            viewer_presented_frames=viewer==null ? 0 : viewer.PresentedFrames,
            display_sync=timer.SyncMode, animation_ticks=timer.Frames, skipped_vblanks=timer.Skipped,
            viewer_progress=reveal.Value, viewer_scale=viewer==null ? 0 : viewer.Scale,
            pet_scale_x=stretchX.Value, pet_scale_y=stretchY.Value, size_multiplier=sizeMultiplier,
            paint_bounds=new { x=(Width-body.Width*stretchX.Value)/2, y=Height-padding-body.Height*stretchY.Value, width=body.Width*stretchX.Value, height=body.Height*stretchY.Value },
            settings_error=settingsError,
            pet_transition=exitStarted>=0 ? "exiting" : (clock.ElapsedMilliseconds-appearedAt<800 ? "entering" : (pressed ? "pressed" : (stretchX.Moving || stretchY.Moving ? "settling" : "idle"))),
            menu_hwnd=dshMenu!=null && dshMenu.Open ? dshMenu.Handle.ToInt64() : (fallbackInput!=null && fallbackInput.Open ? fallbackInput.Handle.ToInt64() : 0),
            menu_renderer=dshMenu!=null && dshMenu.Open ? "dsh-capsule-webview2" : (fallbackInput!=null && fallbackInput.Open ? "native-capsule-fallback" : "idle"),
            input_open=(dshMenu!=null && dshMenu.Open) || (fallbackInput!=null && fallbackInput.Open),
            input_count=submittedInputs.Count,
            menu_theme_hash=dshMenu==null ? "" : dshMenu.ThemeHash, menu_error=dshMenu==null ? "" : dshMenu.Error,
            capture_pid=capture==null ? 0 : capture.Id, frames=frameCount, error=captureError,
            last_frame_utc=lastFrame==DateTime.MinValue ? null : lastFrame.ToString("o"), read_only=true,
            utc=DateTime.UtcNow.ToString("o")
        }); } catch (IOException) { }
    }
    protected override void Dispose(bool disposing) {
        if (disposing) {
            CancelGlobalVoiceRecorder();
            if(voiceTimer!=null){voiceTimer.Stop();voiceTimer.Dispose();voiceTimer=null;}
            if(bubble!=null){bubble.Dispose();bubble=null;}
            if(timer!=null){timer.Stop(); timer.Dispose();}
            if(surface!=null){surface.Dispose();surface=null;}if(painted!=null){painted.Dispose();painted=null;}
            StopCapture(); expanded=false; Owner=null;
            if (viewer!=null) { viewer.Dispose(); viewer=null; }
            if(cachedViewer!=null){cachedViewer.Dispose();cachedViewer=null;}
            if (body!=null) { body.Dispose(); body=null; }
            if (sprite!=null) { sprite.Dispose(); sprite=null; }
            if(dshMenu!=null) { dshMenu.Dispose();dshMenu=null; }
            if(fallbackInput!=null) { fallbackInput.Dispose();fallbackInput=null; }
        }
        base.Dispose(disposing);
    }
}

internal static class DesktopPetProgram {
    [STAThread] private static int Main(string[] args) {
        string errorPath=null;
        try {
            PetNative.SetProcessDpiAwarenessContext(new IntPtr(-4));
            if (args.Length>=4 && args.Length<=6 && args[0]=="--render-expression") {
                PetConfig renderConfig=PetFiles.Json.Deserialize<PetConfig>(File.ReadAllText(args[1]));
                errorPath=Path.Combine(renderConfig.directory,"render-error.json");
                double elapsedSec=args.Length>=5 ? double.Parse(args[4],CultureInfo.InvariantCulture) : 0.55;
                float exitAlpha=args.Length==6 ? (float)double.Parse(args[5],CultureInfo.InvariantCulture) : 1.0f;
                bool isExiting=args.Length==6;
                DesktopPet.RenderExpressionToPng(renderConfig,args[2],elapsedSec,args[3],exitAlpha,isExiting);
                return 0;
            }
            bool capture=args.Length>0 && args[0]=="--capture";
            string file=args[capture ? 1 : 0];
            PetConfig config=PetFiles.Json.Deserialize<PetConfig>(File.ReadAllText(file));
            errorPath=Path.Combine(config.directory,capture ? "capture-error.json" : "error.json");
            if (capture) DesktopCapture.Run(config,int.Parse(args[2]));
            else { Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException); Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false); using (var pet=new DesktopPet(config,file)) Application.Run(pet); }
            return 0;
        } catch (Exception ex) { if (errorPath!=null) PetFiles.WriteJson(errorPath,new { error=ex.ToString() }); return 1; }
    }
}
