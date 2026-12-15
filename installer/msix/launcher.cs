// Nexuzy PMS launcher for the Microsoft Store (MSIX) package.
// Starts the bundled Node.js server without a console window. The existing
// scripts/launch.js starts the server, waits for it and opens the app window.
using System;
using System.Diagnostics;
using System.IO;

class Program
{
    static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(root, "node", "node.exe");
        string launch = Path.Combine(root, "scripts", "launch.js");
        string log = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "NexuzyPMS", "launcher.log");

        if (!File.Exists(node) || !File.Exists(launch))
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(log));
                File.AppendAllText(log, DateTime.Now.ToString("s") + " Missing node.exe or scripts\\launch.js in " + root + Environment.NewLine);
            }
            catch (Exception) { }
            return 1;
        }

        try
        {
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = node;
            info.Arguments = "\"" + launch + "\"";
            info.WorkingDirectory = root;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(info);
            return 0;
        }
        catch (Exception ex)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(log));
                File.AppendAllText(log, DateTime.Now.ToString("s") + " " + ex.Message + Environment.NewLine);
            }
            catch (Exception) { }
            return 1;
        }
    }
}
