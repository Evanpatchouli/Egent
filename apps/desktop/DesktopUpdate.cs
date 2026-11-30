using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;

// Runs outside the application directory so either distribution can be replaced.
internal static class DesktopUpdate
{
    private static Process Start(string executable, string arguments, string workingDirectory)
    {
        var start = new ProcessStartInfo(executable, arguments) {
            WorkingDirectory = workingDirectory, UseShellExecute = false
        };
        start.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_FILE");
        start.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_DIR");
        Process process = Process.Start(start);
        if (process == null) throw new IOException("无法启动程序：" + executable);
        return process;
    }

    private static void StartApplication(string target)
    {
        Start(target, "", Path.GetDirectoryName(target)).Dispose();
    }

    private static void InstallSetup(string staged, string target)
    {
        // NSIS reads the entire remainder of the command line as the /D path.
        string installation = Path.GetDirectoryName(target);
        using (Process setup = Start(staged, "/S --updated /D=" + installation, Path.GetDirectoryName(staged)))
        {
            setup.WaitForExit();
            if (setup.ExitCode != 0)
                throw new IOException("安装程序退出，错误码为 " + setup.ExitCode + "。");
        }
        if (FileVersionInfo.GetVersionInfo(target).FileVersion != FileVersionInfo.GetVersionInfo(staged).FileVersion)
            throw new IOException("安装后的应用版本与下载的安装包不一致。");
    }

    private static int Main(string[] args)
    {
        if (args.Length != 5 || (args[4] != "portable" && args[4] != "installed")) return 1;
        bool portable = args[4] == "portable";
        string target = args[1], staged = args[2];
        string directory = Path.GetDirectoryName(staged);
        string backup = Path.Combine(directory, "previous.exe");
        bool approved = false, stopped = false, restarted = false;
        try
        {
            using (Process original = Process.GetProcessById(int.Parse(args[0])))
            {
                if (!String.Equals(original.MainModule.FileName, target, StringComparison.OrdinalIgnoreCase))
                    return 1;
                using (var sha = SHA256.Create())
                using (var input = File.OpenRead(staged))
                {
                    string digest = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
                    if (!String.Equals(digest, args[3], StringComparison.OrdinalIgnoreCase)) return 1;
                }
                Console.Write("READY\n");
                Console.Out.Flush();
                if (Console.ReadLine() != "INSTALL") return 1;
                approved = true;
                if (!original.WaitForExit(90000)) throw new IOException("等待旧版退出超时。");
                stopped = true;
            }
            if (portable)
            {
                for (int attempt = 0; ; attempt++)
                {
                    try { File.Replace(staged, target, backup); break; }
                    catch (IOException) {
                        if (attempt >= 20 || File.Exists(backup)) throw;
                        Thread.Sleep(250);
                    }
                }
            }
            else
                InstallSetup(staged, target);
            StartApplication(target);
            restarted = true;
        }
        catch (Exception error)
        {
            if (!approved) return 1;
            string message = "更新未完成：" + error.Message;
            try
            {
                if (File.Exists(backup)) {
                    if (File.Exists(target)) File.Replace(backup, target, null);
                    else File.Move(backup, target);
                }
                if (stopped) StartApplication(target);
            }
            catch (Exception recovery)
            {
                message += "\n请从原路径重新打开 Egent。\n" + recovery.Message;
                if (File.Exists(backup)) message += "\n旧版备份：" + backup;
            }
            MessageBox.Show(message, "Egent 更新", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        finally
        {
            if (approved) {
                try {
                    File.Delete(staged);
                    if (restarted) File.Delete(backup);
                    if (!File.Exists(backup)) Directory.Delete(directory);
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
        return 0;
    }
}
