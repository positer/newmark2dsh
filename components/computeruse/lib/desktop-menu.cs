// Floating capsule input host (WebView2 primary + WinForms fallback) with native Windows voice capture.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class PetVoiceRecorder : IDisposable {
    private const int WAVE_MAPPER = -1;
    private const int CALLBACK_EVENT = 0x50000;
    private const int WHDR_DONE = 0x1;
    private const int MAX_PCM_BYTES = 16000 * 2 * 120; // 120s @ 16kHz 16-bit mono

    [StructLayout(LayoutKind.Sequential)]
    private struct WAVEFORMATEX {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WAVEHDR {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    [DllImport("winmm.dll")]
    private static extern int waveInGetNumDevs();
    [DllImport("winmm.dll")]
    private static extern int waveInOpen(out IntPtr phwi, int uDeviceID, ref WAVEFORMATEX lpFormat, IntPtr dwCallback, IntPtr dwInstance, int fdwOpen);
    [DllImport("winmm.dll")]
    private static extern int waveInPrepareHeader(IntPtr hwi, IntPtr pwh, int cbwh);
    [DllImport("winmm.dll")]
    private static extern int waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, int cbwh);
    [DllImport("winmm.dll")]
    private static extern int waveInAddBuffer(IntPtr hwi, IntPtr pwh, int cbwh);
    [DllImport("winmm.dll")]
    private static extern int waveInStart(IntPtr hwi);
    [DllImport("winmm.dll")]
    private static extern int waveInStop(IntPtr hwi);
    [DllImport("winmm.dll")]
    private static extern int waveInReset(IntPtr hwi);
    [DllImport("winmm.dll")]
    private static extern int waveInClose(IntPtr hwi);

    private readonly object sync = new object();
    private IntPtr hWaveIn = IntPtr.Zero;
    private AutoResetEvent dataEvent;
    private Thread pumpThread;
    private volatile bool recording;
    private MemoryStream pcm;
    private byte[][] buffers;
    private GCHandle[] dataPins;
    private GCHandle[] hdrPins;
    private WAVEHDR[] hdrs;
    private int lastSpeechTick;
    private int lastSpeechByte;

    internal bool IsRecording { get { return recording; } }
    internal int TotalBytes { get { lock (sync) { return pcm != null ? (int)pcm.Length : 0; } } }
    internal int LastSpeechTick { get { lock (sync) { return lastSpeechTick; } } }
    internal bool HasSpeechSince(int byteOffset) {
        lock (sync) {
            return pcm != null && lastSpeechByte > byteOffset && ((int)pcm.Length - byteOffset) >= 1600;
        }
    }

    internal bool Start(out string error) {
        error = "";
        if (waveInGetNumDevs() <= 0) {
            error = "No microphone device found";
            return false;
        }
        WAVEFORMATEX fmt = new WAVEFORMATEX();
        fmt.wFormatTag = 1; // PCM
        fmt.nChannels = 1;
        fmt.nSamplesPerSec = 16000;
        fmt.nAvgBytesPerSec = 32000;
        fmt.nBlockAlign = 2;
        fmt.wBitsPerSample = 16;
        fmt.cbSize = 0;

        dataEvent = new AutoResetEvent(false);
        IntPtr handle;
        int rc = waveInOpen(out handle, WAVE_MAPPER, ref fmt, dataEvent.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, CALLBACK_EVENT);
        if (rc != 0 || handle == IntPtr.Zero) {
            dataEvent.Close();
            dataEvent = null;
            error = "waveInOpen failed (" + rc + ")";
            return false;
        }
        hWaveIn = handle;
        pcm = new MemoryStream();
        lastSpeechTick = Environment.TickCount;
        lastSpeechByte = 0;
        int count = 4;
        int bufBytes = 3200; // 100ms
        buffers = new byte[count][];
        dataPins = new GCHandle[count];
        hdrPins = new GCHandle[count];
        hdrs = new WAVEHDR[count];
        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));

        try {
            for (int i = 0; i < count; i++) {
                buffers[i] = new byte[bufBytes];
                dataPins[i] = GCHandle.Alloc(buffers[i], GCHandleType.Pinned);
                hdrs[i] = new WAVEHDR();
                hdrs[i].lpData = dataPins[i].AddrOfPinnedObject();
                hdrs[i].dwBufferLength = (uint)bufBytes;
                hdrPins[i] = GCHandle.Alloc(hdrs[i], GCHandleType.Pinned);
                int prc = waveInPrepareHeader(hWaveIn, hdrPins[i].AddrOfPinnedObject(), hdrSize);
                if (prc != 0) throw new InvalidOperationException("waveInPrepareHeader failed (" + prc + ")");
                int arc = waveInAddBuffer(hWaveIn, hdrPins[i].AddrOfPinnedObject(), hdrSize);
                if (arc != 0) throw new InvalidOperationException("waveInAddBuffer failed (" + arc + ")");
            }
            recording = true;
            pumpThread = new Thread(PumpLoop);
            pumpThread.IsBackground = true;
            pumpThread.Start();
            int src = waveInStart(hWaveIn);
            if (src != 0) throw new InvalidOperationException("waveInStart failed (" + src + ")");
            return true;
        } catch (Exception ex) {
            error = ex.Message;
            Cleanup();
            return false;
        }
    }

    private void PumpLoop() {
        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
        while (recording) {
            dataEvent.WaitOne(120);
            if (!recording) break;
            DrainDoneBuffers(true, hdrSize);
        }
    }

    private void DrainDoneBuffers(bool requeue, int hdrSize) {
        if (hdrPins == null) return;
        for (int i = 0; i < hdrPins.Length; i++) {
            if (!hdrPins[i].IsAllocated) continue;
            IntPtr ptr = hdrPins[i].AddrOfPinnedObject();
            WAVEHDR cur = (WAVEHDR)Marshal.PtrToStructure(ptr, typeof(WAVEHDR));
            if ((cur.dwFlags & WHDR_DONE) == 0) continue;
            if (cur.dwBytesRecorded > 0) {
                int recorded = (int)cur.dwBytesRecorded;
                double sumSq = 0;
                int sampleCount = recorded / 2;
                for (int b = 0; b + 1 < recorded; b += 2) {
                    short s = (short)(buffers[i][b] | (buffers[i][b + 1] << 8));
                    double norm = s / 32768.0;
                    sumSq += norm * norm;
                }
                double rms = sampleCount > 0 ? Math.Sqrt(sumSq / sampleCount) : 0;
                lock (sync) {
                    int allowed = Math.Max(0, MAX_PCM_BYTES - (int)pcm.Length);
                    int take = Math.Min(recorded, allowed);
                    if (take > 0) pcm.Write(buffers[i], 0, take);
                    if (rms > 0.012) {
                        lastSpeechTick = Environment.TickCount;
                        lastSpeechByte = (int)pcm.Length;
                    }
                }
            }
            if (requeue && recording && hWaveIn != IntPtr.Zero) {
                cur.dwFlags &= ~(uint)WHDR_DONE;
                cur.dwBytesRecorded = 0;
                Marshal.StructureToPtr(cur, ptr, false);
                waveInAddBuffer(hWaveIn, ptr, hdrSize);
            }
        }
    }

    private static void WriteCanonicalWave(byte[] audioBytes, string wavPath) {
        using (var fs = new FileStream(wavPath, FileMode.Create, FileAccess.Write, FileShare.None))
        using (var bw = new BinaryWriter(fs)) {
            bw.Write(Encoding.ASCII.GetBytes("RIFF"));
            bw.Write((uint)(36 + audioBytes.Length));
            bw.Write(Encoding.ASCII.GetBytes("WAVE"));
            bw.Write(Encoding.ASCII.GetBytes("fmt "));
            bw.Write((uint)16);
            bw.Write((ushort)1);
            bw.Write((ushort)1);
            bw.Write((uint)16000);
            bw.Write((uint)32000);
            bw.Write((ushort)2);
            bw.Write((ushort)16);
            bw.Write(Encoding.ASCII.GetBytes("data"));
            bw.Write((uint)audioBytes.Length);
            bw.Write(audioBytes);
        }
    }

    internal bool SnapshotRange(int startByteOffset, string wavPath, out int endBytes, out string error) {
        error = "";
        endBytes = startByteOffset;
        byte[] slice;
        lock (sync) {
            if (pcm == null) { error = "Recorder unavailable"; return false; }
            int total = (int)pcm.Length;
            int clampedStart = Math.Max(0, Math.Min(startByteOffset, total));
            clampedStart &= ~1;
            int count = (total - clampedStart) & ~1;
            if (count < 1600) {
                error = "Recording too short or empty";
                return false;
            }
            byte[] full = pcm.GetBuffer();
            slice = new byte[count];
            Buffer.BlockCopy(full, clampedStart, slice, 0, count);
            endBytes = clampedStart + count;
        }
        WriteCanonicalWave(slice, wavPath);
        return true;
    }

    internal bool StopAndSnapshotRange(int startByteOffset, string wavPath, out int endBytes, out string error) {
        error = "";
        recording = false;
        try { if (dataEvent != null) dataEvent.Set(); } catch { }
        if (hWaveIn != IntPtr.Zero) {
            try { waveInStop(hWaveIn); } catch { }
            try { waveInReset(hWaveIn); } catch { }
        }
        if (pumpThread != null) {
            try { pumpThread.Join(500); } catch { }
            pumpThread = null;
        }
        DrainDoneBuffers(false, Marshal.SizeOf(typeof(WAVEHDR)));
        bool ok = SnapshotRange(startByteOffset, wavPath, out endBytes, out error);
        Cleanup();
        return ok;
    }

    internal bool StopAndSave(string wavPath, out string error) {
        int unusedEnd;
        return StopAndSnapshotRange(0, wavPath, out unusedEnd, out error);
    }

    private void Cleanup() {
        recording = false;
        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
        if (hWaveIn != IntPtr.Zero) {
            if (hdrPins != null) {
                for (int i = 0; i < hdrPins.Length; i++) {
                    if (hdrPins[i].IsAllocated) {
                        try { waveInUnprepareHeader(hWaveIn, hdrPins[i].AddrOfPinnedObject(), hdrSize); } catch { }
                    }
                }
            }
            try { waveInClose(hWaveIn); } catch { }
            hWaveIn = IntPtr.Zero;
        }
        if (hdrPins != null) {
            for (int i = 0; i < hdrPins.Length; i++) {
                if (hdrPins[i].IsAllocated) hdrPins[i].Free();
            }
            hdrPins = null;
        }
        if (dataPins != null) {
            for (int i = 0; i < dataPins.Length; i++) {
                if (dataPins[i].IsAllocated) dataPins[i].Free();
            }
            dataPins = null;
        }
        if (dataEvent != null) {
            try { dataEvent.Close(); } catch { }
            dataEvent = null;
        }
        if (pcm != null) {
            try { pcm.Dispose(); } catch { }
            pcm = null;
        }
    }

    public void Dispose() {
        if (recording) {
            try { if (dataEvent != null) dataEvent.Set(); } catch { }
            if (hWaveIn != IntPtr.Zero) { try { waveInReset(hWaveIn); } catch { } }
            if (pumpThread != null) { try { pumpThread.Join(300); } catch { } pumpThread = null; }
        }
        Cleanup();
    }
}

internal sealed class DshPetMenu : Form {
    private readonly PetConfig config;
    private readonly Action<double> choose;
    private readonly Action changed;
    private readonly Action<Point> failed;
    private readonly Action<string> submit;
    private readonly Action voiceToggle;
    private readonly Action<string> draftChanged;
    private readonly WebView2 web = new WebView2();
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    private readonly System.Windows.Forms.Timer animTimer = new System.Windows.Forms.Timer();
    private string currentVoicePhase = "idle";
    private string currentVoiceDetail = "";
    private string currentDraftText = "";
    private int currentDraftRev = -1;
    private Task initialize;
    private Point anchor;
    private Rectangle petBounds;
    private Size clippedSize;
    private float clippedRadius;
    private Point animStartLoc;
    private Point animTargetLoc;
    private double animStartOpacity;
    private double animTargetOpacity;
    private long animStartTick;
    private int animDurationMs;
    private int animMode; // 0 = idle, 1 = opening, 2 = closing
    private int slideDx;
    private int slideDy = 6;
    private DateTime revision = DateTime.MinValue;
    private DateTime attemptedRevision = DateTime.MinValue;
    private bool loadedWithoutTheme;
    private string documentUri;
    private bool loading, closed, documentReady, pendingOpen;
    private bool darkTheme = true;
    private string petLocale = "zh";
    internal string Error = "";
    internal string ThemeHash = "";
    internal int LastDismissTick = unchecked(Environment.TickCount - 10000);
    internal bool Open { get { return Visible && animMode != 2 && (Opacity > 0 || animMode == 1); } }
    internal bool Ready { get { return documentReady && !loading; } }

    internal DshPetMenu(PetConfig config, Action<double> choose, Action changed, Action<Point> failed, Action<string> submit = null, Action voiceToggle = null, Action<string> draftChanged = null) {
        this.config = config;
        this.choose = choose;
        this.changed = changed;
        this.failed = failed;
        this.submit = submit;
        this.voiceToggle = voiceToggle;
        this.draftChanged = draftChanged;
        Text = "NewMate · 快捷输入";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(44, 44, 46);
        Size = new Size(312, 44);
        Opacity = 0;
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.Transparent;
        web.CreationProperties = new CoreWebView2CreationProperties { UserDataFolder = config.menuCachePath };
        Controls.Add(web);
        timer.Interval = 300;
        timer.Tick += delegate { if (!loading && web.CoreWebView2 != null) Reload(false); };
        timer.Start();
        animTimer.Interval = 15;
        animTimer.Tick += OnAnimationTick;
        Deactivate += delegate { if (!loading && Visible && animMode != 2) Dismiss(); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) { if (!closed) { e.Cancel = true; DismissImmediate(); } };
    }

    internal async void SetTheme(bool dark) {
        if (darkTheme == dark) return;
        darkTheme = dark;
        BackColor = dark ? Color.FromArgb(44, 44, 46) : Color.FromArgb(255, 255, 255);
        if (documentReady && web.CoreWebView2 != null) {
            try { await web.CoreWebView2.ExecuteScriptAsync("window.newmateSetTheme(" + (dark ? "true" : "false") + ")"); } catch { }
        }
    }

    internal async void SetLocale(string locale) {
        string next = string.Equals(locale, "en", StringComparison.OrdinalIgnoreCase) ? "en" : "zh";
        if (string.Equals(petLocale, next, StringComparison.Ordinal)) return;
        petLocale = next;
        Text = petLocale == "en" ? "NewMate · Quick Input" : "NewMate · 快捷输入";
        if (documentReady && web.CoreWebView2 != null) {
            try { await web.CoreWebView2.ExecuteScriptAsync("window.newmateSetLocale('" + petLocale + "')"); } catch { }
        }
    }

    private async Task Initialize() {
        await web.EnsureCoreWebView2Async(null);
        if (closed) return;
        var core = web.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
        core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
        core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
            if (documentUri == null || !(e.Uri == documentUri || e.Uri.StartsWith(documentUri + "?", StringComparison.Ordinal))) e.Cancel = true;
        };
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += delegate(object sender, CoreWebView2WebResourceRequestedEventArgs e) {
            string uri = e.Request.Uri;
            if (uri.StartsWith("data:", StringComparison.Ordinal) || (documentUri != null && (uri == documentUri || uri.StartsWith(documentUri + "?", StringComparison.Ordinal)))) return;
            e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(new byte[0]), 403, "Forbidden", "");
        };
        core.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
            try {
                var message = PetFiles.Json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                string kind = Convert.ToString(message["kind"]);
                if (kind == "close") { Dismiss(); return; }
                if (kind == "voice-toggle") { if (voiceToggle != null) voiceToggle(); return; }
                if (kind == "draft") {
                    string rawDraft = message.ContainsKey("text") ? Convert.ToString(message["text"]) : "";
                    currentDraftText = rawDraft == null ? "" : rawDraft.Replace("\r\n", "\n");
                    if (draftChanged != null) draftChanged(currentDraftText);
                    return;
                }
                if (kind == "submit") {
                    string raw = message.ContainsKey("text") ? Convert.ToString(message["text"]) : "";
                    string trimmed = raw == null ? "" : raw.Replace("\r\n", "\n").Trim();
                    if (trimmed.Length > 16000) trimmed = trimmed.Substring(0, 16000);
                    currentDraftText = "";
                    Dismiss();
                    if (trimmed.Length > 0 && submit != null) submit(trimmed);
                    return;
                }
                if (kind == "scale") {
                    double value = Convert.ToDouble(message["value"]);
                    if (Double.IsNaN(value) || Double.IsInfinity(value) || value < .3 || value > 3) return;
                    if (choose != null) choose(value);
                    return;
                }
                if (kind == "ready") {
                    double dpi = Convert.ToDouble(message["dpr"]);
                    if (Double.IsNaN(dpi) || Double.IsInfinity(dpi) || dpi < .5 || dpi > 8) return;
                    int width = (int)Math.Ceiling(Convert.ToDouble(message["width"]) * dpi);
                    int height = (int)Math.Ceiling(Convert.ToDouble(message["height"]) * dpi);
                    if (width < 120 || width > 1200 || height < 32 || height > 600) throw new InvalidDataException("Invalid capsule geometry");
                    var screen = Screen.FromRectangle(petBounds.Width > 0 ? petBounds : new Rectangle(anchor, new Size(1, 1))).WorkingArea;
                    var measuredSize = new Size(Math.Min(width, screen.Width), Math.Min(height, screen.Height));
                    if (Size != measuredSize) Size = measuredSize;
                    Point target = ComputeTargetLocation(screen);
                    animTargetLoc = target;
                    if (animMode == 1) {
                        animStartLoc = new Point(target.X + slideDx, target.Y + slideDy);
                    } else if (animMode == 0) {
                        Location = target;
                    }
                    float radius = (float)Math.Max(0, Math.Min(100, Convert.ToDouble(message["radius"]) * dpi));
                    UpdateRoundedRegion(radius);
                    loading = false;
                    documentReady = true;
                    Error = "";
                    SyncDocumentState();
                    changed();
                    if (!Visible) return;
                    if (pendingOpen) {
                        pendingOpen = false;
                        StartOpenAnimation();
                    }
                }
            } catch (Exception ex) { Error = ex.Message; loading = false; changed(); }
        };
    }

    private void UpdateRoundedRegion(float radius) {
        var old = Region;
        if (old != null && clippedSize == Size && clippedRadius == radius) return;
        using (var path = new GraphicsPath()) {
            if (radius < 1) path.AddRectangle(new Rectangle(Point.Empty, Size));
            else {
                float d = Math.Min(radius * 2, Math.Min(Width, Height));
                path.AddArc(0, 0, d, d, 180, 90);
                path.AddArc(Width - d, 0, d, d, 270, 90);
                path.AddArc(Width - d, Height - d, d, d, 0, 90);
                path.AddArc(0, Height - d, d, d, 90, 90);
                path.CloseFigure();
            }
            Region = new Region(path);
        }
        clippedSize = Size;
        clippedRadius = radius;
        if (old != null) old.Dispose();
    }

    private Point ComputeTargetLocation(Rectangle screen) {
        Rectangle bounds = petBounds.Width > 0 && petBounds.Height > 0 ? petBounds : new Rectangle(anchor, new Size(1, 1));
        bool onLeft = bounds.Left - Width - 10 >= screen.Left;
        int x = onLeft ? bounds.Left - Width - 10 : Math.Min(bounds.Right + 10, screen.Right - Width);
        if (!onLeft && x + Width > screen.Right) x = screen.Right - Width;
        slideDx = onLeft ? 10 : -10;
        slideDy = 6;
        int yCenter = bounds.Top + (bounds.Height - Height) / 2;
        int y = Math.Max(screen.Top + 8, Math.Min(yCenter, screen.Bottom - Height - 8));
        return new Point(Math.Max(screen.Left + 8, x), y);
    }

    private void StartOpenAnimation() {
        Rectangle screen = Screen.FromRectangle(petBounds.Width > 0 ? petBounds : new Rectangle(anchor, new Size(1, 1))).WorkingArea;
        animTargetLoc = ComputeTargetLocation(screen);
        animStartLoc = new Point(animTargetLoc.X + slideDx, animTargetLoc.Y + slideDy);
        Location = animStartLoc;
        animStartOpacity = 0;
        animTargetOpacity = 1;
        Opacity = 0;
        animStartTick = Environment.TickCount;
        animDurationMs = 180;
        animMode = 1;
        animTimer.Start();
        Activate();
        web.Focus();
        if (web.CoreWebView2 != null) {
            try { web.CoreWebView2.ExecuteScriptAsync("window.newmateOpen && window.newmateOpen()"); } catch { }
            SyncDocumentState();
        }
        changed();
    }

    private void OnAnimationTick(object sender, EventArgs e) {
        if (closed || animMode == 0) { animTimer.Stop(); return; }
        long elapsed = unchecked(Environment.TickCount - animStartTick);
        double t = animDurationMs <= 0 ? 1.0 : Math.Max(0.0, Math.Min(1.0, (double)elapsed / animDurationMs));
        double eased = animMode == 1 ? 1.0 - Math.Pow(1.0 - t, 3.0) : t * t;
        int x = (int)Math.Round(animStartLoc.X + (animTargetLoc.X - animStartLoc.X) * eased);
        int y = (int)Math.Round(animStartLoc.Y + (animTargetLoc.Y - animStartLoc.Y) * eased);
        Location = new Point(x, y);
        Opacity = Math.Max(0.0, Math.Min(1.0, animStartOpacity + (animTargetOpacity - animStartOpacity) * eased));
        if (t >= 1.0) {
            int finished = animMode;
            animMode = 0;
            animTimer.Stop();
            if (finished == 2) {
                Hide();
                Opacity = 0;
            } else {
                Location = animTargetLoc;
                Opacity = 1;
                web.Focus();
            }
            changed();
        }
    }

    internal async void Warm() {
        IntPtr restore = PetNative.GetForegroundWindow();
        try {
            var handle = Handle;
            if (initialize == null) initialize = Initialize();
            await initialize;
            if (!closed) Reload(false);
        } catch (Exception ex) { Error = ex.Message; loading = false; changed(); }
        finally {
            try {
                if (!closed && !Visible && PetNative.GetForegroundWindow() == Handle) PetNative.SetForegroundWindow(restore);
            } catch (ObjectDisposedException) { }
        }
    }

    internal async void Present(Point point, double selected, Rectangle bounds) {
        anchor = point;
        petBounds = bounds;
        animMode = 0;
        animTimer.Stop();
        loading = true;
        pendingOpen = true;
        Opacity = 0;
        Rectangle screen = Screen.FromRectangle(bounds.Width > 0 ? bounds : new Rectangle(point, new Size(1, 1))).WorkingArea;
        Location = ComputeTargetLocation(screen);
        try {
            Show();
            if (initialize == null) initialize = Initialize();
            await initialize;
            if (closed) return;
            bool hasTheme = !String.IsNullOrEmpty(config.menuThemePath) && File.Exists(config.menuThemePath);
            bool sameTheme = hasTheme ? File.GetLastWriteTimeUtc(config.menuThemePath) == revision : loadedWithoutTheme;
            if (documentReady && sameTheme) {
                loading = false;
                pendingOpen = false;
                StartOpenAnimation();
            } else {
                Reload(!documentReady);
            }
        } catch (Exception ex) {
            Error = ex.Message;
            loading = false;
            pendingOpen = false;
            Hide();
            changed();
            failed(anchor);
        }
    }

    private void Reload(bool force) {
        try {
            if (String.IsNullOrEmpty(config.menuShellPath) || !File.Exists(config.menuShellPath)) {
                throw new InvalidDataException("Capsule shell missing");
            }
            bool hasTheme = !String.IsNullOrEmpty(config.menuThemePath) && File.Exists(config.menuThemePath);
            DateTime stamp = hasTheme ? File.GetLastWriteTimeUtc(config.menuThemePath) : DateTime.MinValue;
            if (!force) {
                if (hasTheme && (stamp == revision || (!documentReady && stamp == attemptedRevision))) return;
                if (!hasTheme && loadedWithoutTheme) return;
            }
            attemptedRevision = stamp;
            Dictionary<string, object> snapshot = null;
            if (hasTheme) {
                try {
                    snapshot = PetFiles.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(config.menuThemePath));
                } catch { snapshot = null; }
            }
            if (snapshot == null) {
                snapshot = new Dictionary<string, object>();
                snapshot["version"] = 1;
                snapshot["css"] = "";
                snapshot["htmlAttributes"] = new Dictionary<string, object>();
                snapshot["bodyAttributes"] = new Dictionary<string, object>();
            }
            snapshot["dark"] = darkTheme;
            snapshot["locale"] = petLocale;
            string json = PetFiles.Json.Serialize(snapshot).Replace("<", "\\u003c").Replace("\u2028", "\\u2028").Replace("\u2029", "\\u2029");
            string nonce = Guid.NewGuid().ToString("N");
            string html = File.ReadAllText(config.menuShellPath).Replace("__NEWMATE_NONCE__", nonce).Replace("__NEWMATE_SNAPSHOT__", json);
            string file = Path.Combine(config.directory, "menu.html");
            File.WriteAllText(file, html, Encoding.UTF8);
            documentUri = new Uri(file).AbsoluteUri;
            loading = true;
            documentReady = false;
            revision = stamp;
            loadedWithoutTheme = !hasTheme;
            ThemeHash = snapshot.ContainsKey("hash") ? Convert.ToString(snapshot["hash"]) : "";
            web.CoreWebView2.Navigate(documentUri + "?revision=" + DateTime.UtcNow.Ticks);
        } catch (Exception ex) {
            bool presented = Visible;
            Error = ex.Message;
            loading = false;
            pendingOpen = false;
            Hide();
            changed();
            if (presented) failed(anchor);
        }
    }

    internal void UpdateScale(double value) { }

    private async void SyncDocumentState() {
        if (!documentReady || web.CoreWebView2 == null) return;
        try {
            if (!String.IsNullOrEmpty(currentDraftText) || currentDraftRev > 0) {
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateSetDraft && window.newmateSetDraft(" + PetFiles.Json.Serialize(currentDraftText) + ")");
            }
            if (currentVoicePhase != "idle" || !String.IsNullOrEmpty(currentVoiceDetail)) {
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateVoiceState && window.newmateVoiceState(" + PetFiles.Json.Serialize(currentVoicePhase) + "," + PetFiles.Json.Serialize(currentVoiceDetail) + ")");
            }
        } catch { }
    }

    internal async void SetSharedDraft(string text, int rev) {
        string next = text == null ? "" : text;
        if (rev >= 0 && rev < currentDraftRev) return;
        if (rev >= 0) currentDraftRev = rev;
        if (string.Equals(currentDraftText, next, StringComparison.Ordinal)) return;
        currentDraftText = next;
        if (documentReady && web.CoreWebView2 != null) {
            try {
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateSetDraft && window.newmateSetDraft(" + PetFiles.Json.Serialize(next) + ")");
            } catch { }
        }
    }

    internal async void SetExternalVoiceState(string phase, string detail) {
        string nextPhase = String.IsNullOrEmpty(phase) ? "idle" : phase;
        string nextDetail = detail ?? "";
        currentVoicePhase = nextPhase;
        currentVoiceDetail = nextDetail;
        if (documentReady && web.CoreWebView2 != null) {
            try {
                string pJson = PetFiles.Json.Serialize(nextPhase);
                string dJson = PetFiles.Json.Serialize(nextDetail);
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateVoiceState && window.newmateVoiceState(" + pJson + "," + dJson + ")");
            } catch { }
        }
    }

    internal async void PushVoiceResult(string text, string sessionId, int seq, bool commit, string syncedDraft) {
        if (syncedDraft != null) currentDraftText = syncedDraft;
        if (documentReady && web.CoreWebView2 != null) {
            try {
                string meta = "{\"sessionId\":" + PetFiles.Json.Serialize(sessionId ?? "")
                    + ",\"seq\":" + seq
                    + ",\"commit\":" + (commit ? "true" : "false") + "}";
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateVoiceResult && window.newmateVoiceResult(" + PetFiles.Json.Serialize(text ?? "") + "," + meta + ")");
            } catch { }
        }
    }

    internal void Dismiss() {
        if (closed) return;
        loading = false;
        pendingOpen = false;
        LastDismissTick = Environment.TickCount;
        if (!Visible) { animMode = 0; animTimer.Stop(); changed(); return; }
        if (animMode == 2) return;
        animStartLoc = Location;
        animTargetLoc = new Point(Location.X + slideDx, Location.Y + slideDy);
        animStartOpacity = Opacity;
        animTargetOpacity = 0;
        animStartTick = Environment.TickCount;
        animDurationMs = 140;
        animMode = 2;
        animTimer.Start();
        changed();
    }

    internal void DismissImmediate() {
        if (closed) return;
        loading = false;
        pendingOpen = false;
        animMode = 0;
        animTimer.Stop();
        LastDismissTick = Environment.TickCount;
        Hide();
        Opacity = 0;
        changed();
    }

    protected override void Dispose(bool disposing) {
        closed = true;
        if (disposing) { timer.Stop(); timer.Dispose(); animTimer.Stop(); animTimer.Dispose(); web.Dispose(); }
        base.Dispose(disposing);
    }
}

internal sealed class NativeCapsuleInput : Form {
    private readonly TextBox box = new TextBox();
    private readonly Button voiceBtn = new Button();
    private readonly System.Windows.Forms.Timer animTimer = new System.Windows.Forms.Timer();
    private readonly Action<string> submit;
    private readonly Action changed;
    private readonly Action voiceToggle;
    private readonly Action<string> draftChanged;
    private bool suppressDraftEvent = false;
    private string currentVoicePhase = "idle";
    private bool darkTheme = true;
    private string petLocale = "zh";
    private bool closed;
    private int animMode;
    private Point animStartLoc, animTargetLoc;
    private double animStartOpacity, animTargetOpacity;
    private long animStartTick;
    private int animDurationMs;
    private int slideDx = -10, slideDy = 6;
    internal int LastDismissTick = unchecked(Environment.TickCount - 10000);
    internal bool Open { get { return Visible && animMode != 2 && (Opacity > 0 || animMode == 1); } }

    internal NativeCapsuleInput(Action<string> submit, Action changed, string directory = "", Action voiceToggle = null, Action<string> draftChanged = null) {
        this.submit = submit;
        this.changed = changed;
        this.voiceToggle = voiceToggle;
        this.draftChanged = draftChanged;
        Text = "NewMate · 快捷输入";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        Size = new Size(340, 46);
        Padding = new Padding(16, 11, 12, 11);
        Opacity = 0;
        voiceBtn.FlatStyle = FlatStyle.Flat;
        voiceBtn.FlatAppearance.BorderSize = 0;
        voiceBtn.Width = 28;
        voiceBtn.Dock = DockStyle.Right;
        voiceBtn.Text = "🎤";
        voiceBtn.Cursor = Cursors.Hand;
        voiceBtn.TabStop = false;
        voiceBtn.Click += delegate { if (this.voiceToggle != null) this.voiceToggle(); };
        box.BorderStyle = BorderStyle.None;
        box.Multiline = true;
        box.AcceptsReturn = true;
        box.WordWrap = true;
        box.Dock = DockStyle.Fill;
        box.Font = new Font("Microsoft YaHei UI", 10f);
        box.KeyDown += OnBoxKeyDown;
        box.TextChanged += delegate {
            ResizeToContent();
            if (!suppressDraftEvent && this.draftChanged != null) this.draftChanged((box.Text ?? "").Replace("\r\n", "\n"));
        };
        Controls.Add(box);
        Controls.Add(voiceBtn);
        Paint += OnPaintCapsule;
        Deactivate += delegate { if (Visible && animMode != 2) Dismiss(); };
        FormClosing += delegate(object s, FormClosingEventArgs e) { if (!closed) { e.Cancel = true; Hide(); } };
        animTimer.Interval = 15;
        animTimer.Tick += OnAnimTick;
        ApplyTheme(true);
    }

    internal void SetExternalVoiceState(string phase, string detail) {
        currentVoicePhase = String.IsNullOrEmpty(phase) ? "idle" : phase;
        if (currentVoicePhase == "recording") {
            voiceBtn.Text = "⏹";
            voiceBtn.Enabled = true;
        } else if (currentVoicePhase == "transcribing") {
            voiceBtn.Text = "…";
            voiceBtn.Enabled = false;
        } else {
            voiceBtn.Text = "🎤";
            voiceBtn.Enabled = true;
        }
    }

    internal void SetSharedDraft(string text) {
        string next = (text ?? "").Replace("\n", "\r\n");
        if (string.Equals(box.Text ?? "", next, StringComparison.Ordinal)) return;
        suppressDraftEvent = true;
        try {
            box.Text = next;
            box.SelectionStart = next.Length;
        } finally {
            suppressDraftEvent = false;
        }
        ResizeToContent();
    }

    internal void SetLocale(string locale) {
        string next = string.Equals(locale, "en", StringComparison.OrdinalIgnoreCase) ? "en" : "zh";
        if (string.Equals(petLocale, next, StringComparison.Ordinal)) return;
        petLocale = next;
        Text = petLocale == "en" ? "NewMate · Quick Input" : "NewMate · 快捷输入";
    }

    internal void ApplyTheme(bool dark) {
        darkTheme = dark;
        BackColor = dark ? Color.FromArgb(44, 44, 46) : Color.FromArgb(255, 255, 255);
        ForeColor = dark ? Color.FromArgb(243, 244, 246) : Color.FromArgb(17, 24, 39);
        box.BackColor = BackColor;
        box.ForeColor = ForeColor;
        voiceBtn.BackColor = BackColor;
        voiceBtn.ForeColor = ForeColor;
        Invalidate();
    }

    private void OnBoxKeyDown(object sender, KeyEventArgs e) {
        if (e.KeyCode == Keys.Escape) {
            e.SuppressKeyPress = true;
            Dismiss();
            return;
        }
        if (e.KeyCode == Keys.Enter && !e.Shift && !e.Control && !e.Alt) {
            e.SuppressKeyPress = true;
            string text = (box.Text ?? "").Replace("\r\n", "\n").Trim();
            if (text.Length == 0) return;
            if (text.Length > 16000) text = text.Substring(0, 16000);
            box.Clear();
            Dismiss();
            if (submit != null) submit(text);
        }
    }

    private void ResizeToContent() {
        int lines = Math.Max(1, Math.Min(4, box.GetLineFromCharIndex(box.TextLength) + 1));
        int h = Math.Min(132, 22 + lines * 24);
        if (Height != h) {
            Height = h;
            ApplyPillRegion();
        }
    }

    private void ApplyPillRegion() {
        var old = Region;
        using (var path = new GraphicsPath()) {
            float r = Math.Min(23, Height / 2f);
            float d = r * 2;
            path.AddArc(0, 0, d, d, 180, 90);
            path.AddArc(Width - d, 0, d, d, 270, 90);
            path.AddArc(Width - d, Height - d, d, d, 0, 90);
            path.AddArc(0, Height - d, d, d, 90, 90);
            path.CloseFigure();
            Region = new Region(path);
        }
        if (old != null) old.Dispose();
    }

    private void OnPaintCapsule(object sender, PaintEventArgs e) {
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        Color border = darkTheme ? Color.FromArgb(62, 66, 78) : Color.FromArgb(215, 220, 228);
        using (var pen = new Pen(border, 1.5f))
        using (var path = new GraphicsPath()) {
            float r = Math.Min(22, (Height - 2) / 2f);
            float d = r * 2;
            path.AddArc(1, 1, d, d, 180, 90);
            path.AddArc(Width - 2 - d, 1, d, d, 270, 90);
            path.AddArc(Width - 2 - d, Height - 2 - d, d, d, 0, 90);
            path.AddArc(1, Height - 2 - d, d, d, 90, 90);
            path.CloseFigure();
            e.Graphics.DrawPath(pen, path);
        }
    }

    internal void Present(Rectangle bounds) {
        ApplyPillRegion();
        Rectangle screen = Screen.FromRectangle(bounds).WorkingArea;
        bool onLeft = bounds.Left - Width - 10 >= screen.Left;
        int x = onLeft ? bounds.Left - Width - 10 : Math.Min(bounds.Right + 10, screen.Right - Width);
        slideDx = onLeft ? 10 : -10;
        slideDy = 6;
        int y = Math.Max(screen.Top + 8, Math.Min(bounds.Top + (bounds.Height - Height) / 2, screen.Bottom - Height - 8));
        animTargetLoc = new Point(Math.Max(screen.Left + 8, x), y);
        animStartLoc = new Point(animTargetLoc.X + slideDx, animTargetLoc.Y + slideDy);
        Location = animStartLoc;
        Opacity = 0;
        animStartOpacity = 0;
        animTargetOpacity = 1;
        animStartTick = Environment.TickCount;
        animDurationMs = 170;
        animMode = 1;
        Show();
        Activate();
        box.Focus();
        animTimer.Start();
        if (changed != null) changed();
    }

    internal void Dismiss() {
        LastDismissTick = Environment.TickCount;
        if (!Visible || animMode == 2) return;
        animStartLoc = Location;
        animTargetLoc = new Point(Location.X + slideDx, Location.Y + slideDy);
        animStartOpacity = Opacity > 0 ? Opacity : 1;
        animTargetOpacity = 0;
        animStartTick = Environment.TickCount;
        animDurationMs = 130;
        animMode = 2;
        animTimer.Start();
        if (changed != null) changed();
    }

    private void OnAnimTick(object sender, EventArgs e) {
        if (closed || animMode == 0) { animTimer.Stop(); return; }
        long elapsed = unchecked(Environment.TickCount - animStartTick);
        double t = animDurationMs <= 0 ? 1.0 : Math.Max(0.0, Math.Min(1.0, (double)elapsed / animDurationMs));
        double eased = animMode == 1 ? 1.0 - Math.Pow(1.0 - t, 3.0) : t * t;
        Location = new Point((int)Math.Round(animStartLoc.X + (animTargetLoc.X - animStartLoc.X) * eased), (int)Math.Round(animStartLoc.Y + (animTargetLoc.Y - animStartLoc.Y) * eased));
        Opacity = Math.Max(0.0, Math.Min(1.0, animStartOpacity + (animTargetOpacity - animStartOpacity) * eased));
        if (t >= 1.0) {
            int done = animMode;
            animMode = 0;
            animTimer.Stop();
            if (done == 2) { Hide(); Opacity = 0; }
            else { Location = animTargetLoc; Opacity = 1; box.Focus(); }
            if (changed != null) changed();
        }
    }

    protected override void Dispose(bool disposing) {
        closed = true;
        if (disposing) { animTimer.Stop(); animTimer.Dispose(); box.Dispose(); voiceBtn.Dispose(); }
        base.Dispose(disposing);
    }
}
