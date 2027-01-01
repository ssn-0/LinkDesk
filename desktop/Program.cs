using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LinkDeskDesktop
{
    internal static class Program
    {
        private const string MutexName = @"Local\LinkDeskDesktopSingleInstance";
        private const string PipeName = @"LinkDeskDesktopShowPipe";

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // 已有实例运行：通知它把主窗口显示出来，然后本进程退出
                    try
                    {
                        using (NamedPipeClientStream client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out))
                        {
                            client.Connect(1500);
                            client.WriteByte(1);
                            client.Flush();
                        }
                    }
                    catch { }
                    return;
                }

                Application.Run(new MainForm());
                GC.KeepAlive(mutex);
            }
        }
    }

    public class MainForm : Form
    {
        private WebView2 webView;
        private NotifyIcon trayIcon;
        private ContextMenuStrip trayMenu;
        private ToolStripMenuItem autoStartItem;
        private Process nodeProcess;
        private bool ownsNodeProcess = false;
        private bool isExiting = false;
        private bool initialLoadDone = false;
        private int serverPort = 8080;
        private string serverBaseUrl = "http://127.0.0.1:8080";
        private string appRoot;
        private string dataDir;
        private string logFile;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();

        public MainForm()
        {
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Log("未处理异常 UnhandledException: " + e.ExceptionObject);
            };
            Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e)
            {
                Log("UI线程异常 ThreadException: " + e.Exception);
            };
            Application.ApplicationExit += delegate { Log("ApplicationExit 触发"); };

            appRoot = AppDomain.CurrentDomain.BaseDirectory;
            Text = "闪传 LinkDesk · 办公互传";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1240, 820);
            MinimumSize = new Size(860, 580);
            BackColor = Color.FromArgb(242, 244, 249);

            string icoPath = Path.Combine(appRoot, "app.ico");
            if (File.Exists(icoPath))
            {
                try { Icon = new Icon(icoPath); } catch { }
            }

            dataDir = ResolveDataDir();
            Directory.CreateDirectory(dataDir);
            logFile = Path.Combine(dataDir, "desktop-shell.log");
            Log("外壳启动");

            BuildTray();
            StartPipeListener();

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.CreationProperties = null;
            Controls.Add(webView);

            FormClosing += OnFormClosing;
            Shown += OnShown;
        }

        private void Log(string msg)
        {
            try
            {
                File.AppendAllText(logFile, DateTime.Now.ToString("HH:mm:ss ") + msg + "\r\n", Encoding.UTF8);
            }
            catch { }
        }

        private string ResolveDataDir()
        {
            try
            {
                string candidate = Path.Combine(appRoot, "data");
                Directory.CreateDirectory(candidate);
                string probe = Path.Combine(candidate, ".write_probe");
                File.WriteAllText(probe, "1");
                File.Delete(probe);
                return candidate;
            }
            catch
            {
                string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LinkDesk", "data");
                Directory.CreateDirectory(local);
                return local;
            }
        }

        private void BuildTray()
        {
            trayMenu = new ContextMenuStrip();
            ToolStripMenuItem openItem = new ToolStripMenuItem("打开闪传主窗口");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { ShowMainWindow(); };

            ToolStripMenuItem qrItem = new ToolStripMenuItem("显示手机连接二维码");
            qrItem.Click += delegate
            {
                ShowMainWindow();
                RunScriptSafe("var b=document.getElementById('showQrBtn')||document.getElementById('openConnCenterBtn');if(b)b.click();");
            };

            ToolStripMenuItem folderItem = new ToolStripMenuItem("打开文件保存文件夹");
            folderItem.Click += delegate { OpenStorageFolder(); };

            autoStartItem = new ToolStripMenuItem("开机自动启动");
            autoStartItem.Checked = IsAutoStartEnabled();
            autoStartItem.Click += delegate { ToggleAutoStart(); };

            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出闪传（停止互传服务）");
            exitItem.Click += delegate { ConfirmAndExit(); };

            trayMenu.Items.Add(openItem);
            trayMenu.Items.Add(qrItem);
            trayMenu.Items.Add(folderItem);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(autoStartItem);
            trayMenu.Items.Add(exitItem);

            trayIcon = new NotifyIcon();
            trayIcon.Icon = Icon != null ? (Icon)Icon.Clone() : SystemIcons.Application;
            trayIcon.Text = "闪传 LinkDesk · 互传服务运行中";
            trayIcon.ContextMenuStrip = trayMenu;
            trayIcon.Visible = true;
            trayIcon.MouseClick += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) ShowMainWindow();
            };
            trayIcon.BalloonTipClicked += delegate { ShowMainWindow(); };
        }

        private void StartPipeListener()
        {
            Thread t = new Thread(delegate()
            {
                while (!isExiting)
                {
                    try
                    {
                        using (NamedPipeServerStream server = new NamedPipeServerStream(ProgramPipeName(), PipeDirection.In))
                        {
                            server.WaitForConnection();
                            try { server.ReadByte(); } catch { }
                        }
                        if (!isExiting) BeginInvoke(new Action(ShowMainWindow));
                    }
                    catch { Thread.Sleep(500); }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private string ProgramPipeName()
        {
            return "LinkDeskDesktopShowPipe";
        }

        private void OnShown(object sender, EventArgs e)
        {
            EnsureBackendAndLoad();
        }

        private void EnsureBackendAndLoad()
        {
            Label loading = new Label();
            loading.Text = "正在启动闪传本地服务，请稍候…";
            loading.Dock = DockStyle.Top;
            loading.Height = 38;
            loading.TextAlign = ContentAlignment.MiddleCenter;
            Controls.Add(loading);
            loading.BringToFront();

            Task.Run(delegate
            {
                bool ready = false;
                // 1. 检测 8080 是否已有 LinkDesk 在运行（避免与已有 npm start 服务冲突）
                if (Environment.GetEnvironmentVariable("LINKDESK_FORCE_OWN_NODE") != "1" && IsLinkDeskHealth("http://127.0.0.1:8080"))
                {
                    serverPort = 8080;
                    ownsNodeProcess = false;
                    ready = true;
                    Log("检测到已有 LinkDesk 服务在 8080 运行，直接复用");
                }
                else
                {
                    // 找一个可用端口
                    int preferredPort = 8080;
                    string envPort = Environment.GetEnvironmentVariable("LINKDESK_PREFERRED_PORT");
                    if (!string.IsNullOrEmpty(envPort)) { int.TryParse(envPort, out preferredPort); }
                    if (preferredPort <= 0) preferredPort = 8080;
                    serverPort = FindFreePort(preferredPort);
                    serverBaseUrl = "http://127.0.0.1:" + serverPort;
                    ready = StartOwnNodeProcess();
                }

                if (!ready)
                {
                    BeginInvoke(new Action(delegate
                    {
                        Controls.Remove(loading);
                        MessageBox.Show("本地互传服务启动失败，请查看日志：\n" + logFile, "闪传 LinkDesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                    return;
                }

                serverBaseUrl = "http://127.0.0.1:" + serverPort;
                BeginInvoke(new Action(delegate
                {
                    Controls.Remove(loading);
                    InitWebView();
                }));
            });
        }

        private bool StartOwnNodeProcess()
        {
            string nodeExe = Path.Combine(appRoot, "runtime", "node.exe");
            string serverScript = Path.Combine(appRoot, "app", "server", "index.js");
            if (!File.Exists(nodeExe))
            {
                nodeExe = "node.exe";
            }
            if (!File.Exists(serverScript))
            {
                // 开发环境回退：外壳 EXE 在 dist 子目录时向项目根寻找
                serverScript = Path.GetFullPath(Path.Combine(appRoot, "..", "..", "server", "index.js"));
            }

            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = nodeExe;
                    psi.Arguments = "\"" + serverScript + "\" --port=" + serverPort;
                    psi.WorkingDirectory = Path.GetDirectoryName(serverScript);
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    psi.EnvironmentVariables["LINKDESK_NO_OPEN"] = "1";
                    psi.EnvironmentVariables["LINKDESK_DATA_DIR"] = dataDir;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;

                    nodeProcess = new Process();
                    nodeProcess.StartInfo = psi;
                    nodeProcess.EnableRaisingEvents = true;
                    nodeProcess.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev)
                    {
                        if (!string.IsNullOrEmpty(ev.Data)) Log("[node] " + ev.Data);
                    };
                    nodeProcess.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev)
                    {
                        if (!string.IsNullOrEmpty(ev.Data)) Log("[node-err] " + ev.Data);
                    };
                    nodeProcess.Exited += delegate
                    {
                        Log("Node 子进程退出，退出码：" + (nodeProcess != null ? nodeProcess.ExitCode.ToString() : "?"));
                    };
                    nodeProcess.Start();
                    nodeProcess.BeginOutputReadLine();
                    nodeProcess.BeginErrorReadLine();
                    ownsNodeProcess = true;
                    Log("已启动内嵌 Node 后端，端口 " + serverPort + "，PID " + nodeProcess.Id);

                    for (int i = 0; i < 60; i++)
                    {
                        if (IsLinkDeskHealth(serverBaseUrl)) return true;
                        Thread.Sleep(200);
                    }
                    Log("后端健康检查超时，尝试重启");
                    TryKillOwnNode();
                }
                catch (Exception ex)
                {
                    Log("启动后端异常：" + ex.Message);
                }
                serverPort++;
                serverBaseUrl = "http://127.0.0.1:" + serverPort;
            }
            return false;
        }

        private int FindFreePort(int startPort)
        {
            for (int p = startPort; p < startPort + 30; p++)
            {
                System.Net.Sockets.TcpListener l = null;
                try
                {
                    l = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Any, p);
                    l.Server.ExclusiveAddressUse = true;
                    l.Start();
                    l.Stop();
                    return p;
                }
                catch
                {
                    try { if (l != null) l.Stop(); } catch { }
                }
            }
            return startPort;
        }

        private bool IsLinkDeskHealth(string baseUrl)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/health");
                req.Proxy = null; // 直连本机，避免系统 VPN/代理劫持 127.0.0.1 请求
                req.Timeout = 800;
                req.ReadWriteTimeout = 800;
                req.Method = "GET";
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    if ((int)resp.StatusCode != 200) return false;
                    using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = sr.ReadToEnd();
                        return body.Contains("LinkDesk") || body.Contains("\"ok\":true");
                    }
                }
            }
            catch { return false; }
        }

        private async void InitWebView()
        {
            try
            {
                string userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LinkDesk", "webview2-profile");
                Directory.CreateDirectory(userData);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userData);
                await webView.EnsureCoreWebView2Async(env);

                webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                webView.CoreWebView2.Settings.AreDevToolsEnabled = true;
                await webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("window.LinkDeskDesktopHost = true;");

                webView.CoreWebView2.WebMessageReceived += OnWebMessage;
                webView.Source = new Uri("http://localhost:" + serverPort + "/");
                initialLoadDone = true;
                Log("WebView2 已加载主界面");
            }
            catch (Exception ex)
            {
                Log("WebView2 初始化失败：" + ex);
                // 若 WebView2 运行时不可用，退回系统默认浏览器打开
                try { Process.Start("http://localhost:" + serverPort + "/"); } catch { }
            }
        }

        private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string raw = e.WebMessageAsJson;
            Dictionary<string, object> msg = null;
            try { msg = json.Deserialize<Dictionary<string, object>>(raw); } catch { }
            if (msg == null || !msg.ContainsKey("type")) return;
            string type = Convert.ToString(msg["type"]);

            if (type == "notify")
            {
                string title = msg.ContainsKey("title") ? Convert.ToString(msg["title"]) : "闪传通知";
                string body = msg.ContainsKey("body") ? Convert.ToString(msg["body"]) : "";
                BeginInvoke(new Action(delegate
                {
                    if (!this.Visible) trayIcon.ShowBalloonTip(3500, title, body, ToolTipIcon.Info);
                }));
            }
            else if (type == "copyFile")
            {
                string name = msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "file";
                string relUrl = msg.ContainsKey("url") ? Convert.ToString(msg["url"]) : "";
                Task.Run(delegate { HandleCopyFile(name, relUrl); });
            }
            else if (type == "saveAs")
            {
                string name = msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "file";
                string relUrl = msg.ContainsKey("url") ? Convert.ToString(msg["url"]) : "";
                BeginInvoke(new Action(delegate { HandleSaveAs(name, relUrl); }));
            }
        }

        private string DownloadToTemp(string relUrl, string name)
        {
            string cacheDir = Path.Combine(Path.GetTempPath(), "LinkDeskCopyCache");
            Directory.CreateDirectory(cacheDir);
            // 清理超过 1 天的旧缓存文件
            try
            {
                foreach (string f in Directory.GetFiles(cacheDir))
                {
                    if (File.GetLastWriteTime(f) < DateTime.Now.AddDays(-1)) File.Delete(f);
                }
            }
            catch { }

            string safeName = SanitizeFileName(name);
            // 每次生成唯一文件名，防止覆盖后影响剪贴板中尚未发送的文件
            string uniqueName = Guid.NewGuid().ToString("N").Substring(0, 6) + "_" + safeName;
            string dest = Path.Combine(cacheDir, uniqueName);
            string fullUrl = relUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? relUrl : serverBaseUrl + relUrl;

            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(fullUrl);
            req.Proxy = null;
            req.Timeout = 60000;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (Stream input = resp.GetResponseStream())
            using (FileStream output = File.Create(dest))
            {
                input.CopyTo(output);
            }
            return dest;
        }

        private void HandleCopyFile(string name, string relUrl)
        {
            try
            {
                string localPath = DownloadToTemp(relUrl, name);
                BeginInvoke(new Action(delegate
                {
                    try
                    {
                        StringCollection paths = new StringCollection();
                        paths.Add(localPath);
                        DataObject obj = new DataObject();
                        obj.SetFileDropList(paths);
                        Clipboard.SetDataObject(obj, true);
                        NotifyJs(true, "文件已复制！可到微信/QQ聊天框或桌面按 Ctrl+V 粘贴");
                        trayIcon.ShowBalloonTip(2500, "文件已复制", "打开微信聊天窗口按 Ctrl+V 即可直接发送文件", ToolTipIcon.Info);
                    }
                    catch (Exception ex)
                    {
                        NotifyJs(false, "写入剪贴板失败：" + ex.Message);
                    }
                }));
            }
            catch (Exception ex)
            {
                BeginInvoke(new Action(delegate { NotifyJs(false, "准备文件失败：" + ex.Message); }));
            }
        }

        private void HandleSaveAs(string name, string relUrl)
        {
            string safeName = SanitizeFileName(name);
            string target = null;
            using (SaveFileDialog dlg = new SaveFileDialog())
            {
                dlg.Title = "另存为文件（默认保存到桌面）";
                dlg.InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                dlg.FileName = safeName;
                dlg.Filter = "所有文件 (*.*)|*.*";
                dlg.OverwritePrompt = true;
                if (dlg.ShowDialog(this) == DialogResult.OK) target = dlg.FileName;
            }
            if (string.IsNullOrEmpty(target)) return;

            NotifyJs(true, "正在保存文件到所选位置…");
            Task.Run(delegate
            {
                try
                {
                    string fullUrl = relUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? relUrl : serverBaseUrl + relUrl;
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(fullUrl);
                    req.Proxy = null;
                    req.Timeout = 120000;
                    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                    using (Stream input = resp.GetResponseStream())
                    using (FileStream output = File.Create(target))
                    {
                        input.CopyTo(output);
                    }
                    BeginInvoke(new Action(delegate
                    {
                        NotifyJs(true, "已保存到：" + target);
                    }));
                }
                catch (Exception ex)
                {
                    BeginInvoke(new Action(delegate { NotifyJs(false, "另存为失败：" + ex.Message); }));
                }
            });
        }

        private string SanitizeFileName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "file";
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
            if (name.Length > 120) name = name.Substring(0, 120);
            return name;
        }

        private void NotifyJs(bool ok, string message)
        {
            if (!initialLoadDone || webView == null) return;
            RunScriptSafe("window.LinkDeskNativeCallback && window.LinkDeskNativeCallback('desktop', JSON.stringify({ok:" + (ok ? "true" : "false") + ",message:" + JsonQuote(message) + "}));");
        }

        private string JsonQuote(string s)
        {
            if (s == null) return "\"\"";
            StringBuilder sb = new StringBuilder();
            sb.Append("\"");
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\t': sb.Append("\\t"); break;
                    default: sb.Append(c); break;
                }
            }
            sb.Append("\"");
            return sb.ToString();
        }

        private void RunScriptSafe(string script)
        {
            try
            {
                if (webView != null && webView.CoreWebView2 != null)
                {
                    webView.CoreWebView2.ExecuteScriptAsync(script);
                }
            }
            catch { }
        }

        private void ShowMainWindow()
        {
            if (isExiting) return;
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
            TopMost = true;
            TopMost = false;
            BringToFront();
        }

        private void OpenStorageFolder()
        {
            string dir = dataDir;
            try
            {
                using (WebClient wc = new WebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    string info = wc.DownloadString(serverBaseUrl + "/api/info");
                    // 简易提取 storageDir（避免复杂正则）
                    string key = "\"storageDir\":";
                    int idx = info.IndexOf(key);
                    if (idx >= 0)
                    {
                        int q1 = info.IndexOf('"', idx + key.Length);
                        int q2 = info.IndexOf('"', q1 + 1);
                        while (info[q2 - 1] == '\\') q2 = info.IndexOf('"', q2 + 1);
                        string raw = info.Substring(q1 + 1, q2 - q1 - 1);
                        dir = raw.Replace("\\\\", "\\").Replace("\\/", "/");
                    }
                }
            }
            catch { }

            try
            {
                Directory.CreateDirectory(dir);
                Process.Start("explorer.exe", "\"" + dir + "\"");
            }
            catch (Exception ex)
            {
                MessageBox.Show("打开文件夹失败：" + ex.Message, "闪传");
            }
        }

        private string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private string RunValueName = "LinkDeskDesktop";

        private bool IsAutoStartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(RunValueName);
                    return val != null && Convert.ToString(val).Contains("LinkDesk");
                }
            }
            catch { return false; }
        }

        private void ToggleAutoStart()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    bool next = !IsAutoStartEnabled();
                    if (next) key.SetValue(RunValueName, "\"" + Application.ExecutablePath + "\"");
                    else key.DeleteValue(RunValueName, false);
                    autoStartItem.Checked = next;
                    trayIcon.ShowBalloonTip(2000, "开机自动启动", next ? "已开启：开机后将自动在托盘运行闪传" : "已关闭开机自动启动", ToolTipIcon.Info);
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("设置失败：" + ex.Message);
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            Log("FormClosing 触发, CloseReason=" + e.CloseReason + ", isExiting=" + isExiting);
            // 除主动点托盘「退出」（isExiting=true）与 Windows 关机外，所有关窗动作一律最小化到托盘
            if (!isExiting && e.CloseReason != CloseReason.WindowsShutDown)
            {
                try { e.Cancel = true; Hide(); } catch { }
                Log("已拦截关窗并最小化到托盘：Visible=" + this.Visible + "，后端服务继续运行");
                try { trayIcon.ShowBalloonTip(2600, "闪传已最小化到托盘", "互传服务继续在后台运行，手机可正常收发文件。右键托盘图标可退出。", ToolTipIcon.Info); } catch { }
            }
        }

        private void ConfirmAndExit()
        {
            DialogResult r = MessageBox.Show("退出闪传将停止本机互传服务，手机和其他电脑将无法再向本机传输文件。\n\n确定退出吗？", "退出闪传", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r != DialogResult.Yes) return;
            isExiting = true;
            try { webView.Dispose(); } catch { }
            TryKillOwnNode();
            trayIcon.Visible = false;
            trayIcon.Dispose();
            Application.Exit();
        }

        private void TryKillOwnNode()
        {
            try
            {
                if (ownsNodeProcess && nodeProcess != null && !nodeProcess.HasExited)
                {
                    // 结束整个子进程树（taskkill /T /F），确保不残留后台 node
                    ProcessStartInfo psi = new ProcessStartInfo("taskkill.exe", "/PID " + nodeProcess.Id + " /T /F");
                    psi.CreateNoWindow = true;
                    psi.UseShellExecute = false;
                    Process p = Process.Start(psi);
                    if (p != null) p.WaitForExit(3000);
                }
            }
            catch { }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && isExiting)
            {
                TryKillOwnNode();
            }
            base.Dispose(disposing);
        }
    }
}
