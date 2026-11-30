using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class PortableLauncher
{
    private const string LeaseName = ".in-use";
    private static readonly Regex RuntimeName = new Regex(@"\Aruntime-[a-f0-9]{64}\z");

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string data = Environment.GetEnvironmentVariable("EGENT_DATA_DIR");
            string application = String.IsNullOrEmpty(data)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData,
                    Environment.SpecialFolderOption.DoNotVerify), "Egent")
                : Path.GetFullPath(data);
            string cache = Path.Combine(application, "portable-runtime");
            CheckDirectory(application);
            CheckDirectory(cache);
            string runtime = Path.Combine(cache, "runtime-" + PortableMetadata.Payload);
            using (Process launcher = Process.GetCurrentProcess())
            using (FileStream lease = Prepare(cache, runtime))
            {
                string source = launcher.MainModule.FileName;
                var start = new ProcessStartInfo(Path.Combine(runtime, "Egent.exe"), EncodeArguments(args)) {
                    WorkingDirectory = runtime, UseShellExecute = false
                };
                start.EnvironmentVariables["PORTABLE_EXECUTABLE_FILE"] = source;
                start.EnvironmentVariables["PORTABLE_EXECUTABLE_DIR"] = Path.GetDirectoryName(source);
                using (Process app = Process.Start(start))
                {
                    if (app == null) throw new IOException("无法启动 Egent。");
                    app.WaitForExit();
                    return app.ExitCode;
                }
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Egent 便携版", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void CheckDirectory(string path)
    {
        Directory.CreateDirectory(path);
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("运行缓存必须位于普通文件夹：" + path);
    }

    private static bool IsSharingViolation(IOException error)
    {
        int code = error.HResult & 0xFFFF;
        return code == 32 || code == 33;
    }

    private static FileStream LockCache(string cache)
    {
        string path = Path.Combine(cache, ".prepare-lock");
        var elapsed = Stopwatch.StartNew();
        while (true)
        {
            try { return File.Open(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException error)
            {
                if (!IsSharingViolation(error) || elapsed.ElapsedMilliseconds >= 90000) throw;
                Thread.Sleep(50);
            }
        }
    }

    private static FileStream Prepare(string cache, string runtime)
    {
        using (LockCache(cache))
        {
            string lease = Path.Combine(runtime, LeaseName);
            if (!Directory.Exists(runtime) ||
                (File.GetAttributes(runtime) & FileAttributes.ReparsePoint) != 0 ||
                !File.Exists(lease) ||
                !File.Exists(Path.Combine(runtime, "Egent.exe")) ||
                !File.Exists(Path.Combine(runtime, "resources", "app", "server.mjs")))
            {
                DeleteIdleRuntime(runtime);
                string staging = Path.Combine(cache, ".extracting");
                try
                {
                    DeleteIdleRuntime(staging);
                    CheckDirectory(staging);
                    using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("egent-runtime.zip"))
                    {
                        if (payload == null) throw new InvalidDataException("便携启动器缺少运行文件。");
                        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
                            archive.ExtractToDirectory(staging);
                    }
                    using (File.Create(Path.Combine(staging, LeaseName))) { }
                    Directory.Move(staging, runtime);
                }
                finally
                {
                    if (Directory.Exists(staging)) DeleteIdleRuntime(staging);
                }
                foreach (string previous in Directory.EnumerateDirectories(cache))
                {
                    if (previous == runtime || !RuntimeName.IsMatch(Path.GetFileName(previous))) continue;
                    try { DeleteIdleRuntime(previous); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
            }
            return File.Open(lease, FileMode.Open, FileAccess.Read, FileShare.Read);
        }
    }

    // The cache lock prevents another launcher from taking a lease during cleanup.
    private static void DeleteIdleRuntime(string runtime)
    {
        if (!Directory.Exists(runtime)) return;
        if ((File.GetAttributes(runtime) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("运行缓存不能是链接：" + runtime);
        string lease = Path.Combine(runtime, LeaseName);
        if (File.Exists(lease))
        {
            using (File.Open(lease, FileMode.Open, FileAccess.Read, FileShare.None)) { }
        }
        Directory.Delete(runtime, true);
    }

    private static string EncodeArguments(string[] args)
    {
        var result = new StringBuilder();
        foreach (string arg in args)
        {
            if (result.Length != 0) result.Append(' ');
            result.Append('"');
            int slashes = 0;
            foreach (char character in arg)
            {
                if (character == '\\') { slashes++; continue; }
                result.Append('\\', character == '"' ? slashes * 2 + 1 : slashes);
                result.Append(character);
                slashes = 0;
            }
            result.Append('\\', slashes * 2);
            result.Append('"');
        }
        return result.ToString();
    }
}
