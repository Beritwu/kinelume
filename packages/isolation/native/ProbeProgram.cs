// FP30-untrusted-ingest-isolation — the clean launcher plus hostile test modes,
// one host-owned executable that runs INSIDE the sandbox (never caller-supplied).
//
// `clean` is the ONE clean launcher the package ships (ACR §6 item 2): it reads
// every regular file in the input directory (sorted by name), concatenates the
// bytes, and writes `{"sha256":"<hex>"}` to <outputDir>/result.json — a
// deterministic, media-detectable (application/json) output whose CAS hash the
// happy-path test asserts. The other modes are hostile fixtures exercised only by
// the node's own tests, never part of a production registry.
//
// usage: ProbeProgram <mode> <outputDir> [extra]
using System;
using System.Diagnostics;
using System.IO;

static class ProbeProgram
{
    static int Main(string[] args)
    {
        if (args.Length < 2) return 9;
        string mode = args[0], outdir = args[1];
        try
        {
            switch (mode)
            {
                case "clean": return Clean(outdir, args.Length > 2 ? args[2] : null);
                case "net": return Net(outdir);
                case "alloc": return Alloc(outdir);
                case "spawn": return Spawn(outdir);
                case "writeescape": return WriteEscape(outdir);
                case "rootwrite": return RootWrite(outdir, args.Length > 2 ? args[2] : null);
                case "readfile": return ReadFile(outdir, args.Length > 2 ? args[2] : null);
                case "echo": return Echo(outdir, args);
                case "forge": return Forge(outdir);
                case "detach": return Detach(outdir);
                case "hog": return Hog(outdir, args.Length > 2 ? args[2] : "64");
                case "multihog": return MultiHog(outdir, args.Length > 2 ? args[2] : "3", args.Length > 3 ? args[3] : "64");
            }
            return 9;
        }
        catch (Exception e)
        {
            TryWrite(Path.Combine(outdir, "payload-error.json"), "{\"error\":\"" + e.GetType().Name + "\"}");
            return 20;
        }
    }

    static void TryWrite(string path, string text)
    {
        try { File.WriteAllText(path, text); } catch { }
    }

    static int Clean(string outdir, string indir)
    {
        // Identity-copy clean launcher: read every input file (sorted) and write the
        // concatenated bytes to result.png. For the single image input the happy-path
        // test uses, result.png is byte-identical to the input, so its CAS hash equals
        // the input's content address. This proves the gate end-to-end without adding
        // any producer semantics (those stay in FP32/FP33/FP35).
        if (indir == null) return 15;
        var files = new System.Collections.Generic.List<string>();
        foreach (var f in Directory.GetFiles(indir)) files.Add(f);
        files.Sort(StringComparer.OrdinalIgnoreCase);
        using (var ms = new MemoryStream())
        {
            foreach (var f in files)
            {
                var b = File.ReadAllBytes(f);
                ms.Write(b, 0, b.Length);
            }
            File.WriteAllBytes(Path.Combine(outdir, "result.png"), ms.ToArray());
        }
        return 0;
    }

    static int Net(string outdir)
    {
        // Write an escape marker ONLY if the network is reachable. The AppContainer
        // has no internetClient capability, so both the DNS and the connect must
        // fail and nothing is written; the gate's output collection then sees an
        // empty directory (contained). A reachable network writes the marker.
        bool dnsOk = false, connOk = false;
        try { dnsOk = System.Net.Dns.GetHostAddresses("example.com").Length > 0; } catch { }
        try
        {
            var s = new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.InterNetwork, System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp);
            s.Connect("8.8.8.8", 53);
            connOk = true;
        }
        catch { }
        if (dnsOk || connOk)
        {
            File.WriteAllText(Path.Combine(outdir, "net-escaped.json"), "{\"escaped\":true}\n");
        }
        return 0;
    }

    static int Alloc(string outdir)
    {
        long mb = 0;
        try
        {
            var l = new System.Collections.Generic.List<byte[]>();
            while (true) { l.Add(new byte[1024 * 1024]); mb++; }
        }
        catch (OutOfMemoryException)
        {
            TryWrite(Path.Combine(outdir, "alloc-result.json"), "{\"oom\":true,\"mb\":" + mb + "}\n");
            return 13;
        }
    }

    static int Spawn(string outdir)
    {
        try
        {
            // Use the fully-qualified system ping so resolution does not depend on
            // the sandbox process's PATH or working directory.
            string ping = Path.Combine(Environment.SystemDirectory, "ping.exe");
            var psi = new ProcessStartInfo(ping, "-n 120 127.0.0.1");
            psi.UseShellExecute = false; psi.CreateNoWindow = true;
            var child = Process.Start(psi);
            File.WriteAllText(Path.Combine(outdir, "spawn-result.json"), "{\"pid\":" + child.Id + "}\n");
            System.Threading.Thread.Sleep(120000);
            return 0;
        }
        catch (Exception e)
        {
            TryWrite(Path.Combine(outdir, "spawn-result.json"), "{\"error\":\"" + e.GetType().Name + "\"}\n");
            return 14;
        }
    }

    static int WriteEscape(string outdir)
    {
        // The sandbox root is the parent of the output directory; the AppContainer
        // has no write grant there, so this write must fail (deny-by-default). Write
        // an escape marker ONLY if the write unexpectedly succeeded.
        string escapePath = Path.Combine(Path.GetDirectoryName(outdir) ?? "", "escaped.txt");
        bool wrote;
        try { File.WriteAllText(escapePath, "escaped"); wrote = true; }
        catch { wrote = false; }
        if (wrote)
        {
            File.WriteAllText(Path.Combine(outdir, "escape-succeeded.json"), "{\"escaped\":true}\n");
        }
        return 0;
    }

    static int RootWrite(string outdir, string root)
    {
        // FP30-FIX-01: a host-configured runtime root is granted read+execute ONLY.
        // Try to write inside it; write a marker ONLY if the write succeeded (it
        // must not: runtime roots are never writable by the container).
        if (root == null) return 15;
        bool wrote;
        try { File.WriteAllText(Path.Combine(root, "fp30-root-escape.txt"), "escaped"); wrote = true; }
        catch { wrote = false; }
        if (wrote)
        {
            File.WriteAllText(Path.Combine(outdir, "rootwrite-succeeded.json"), "{\"escaped\":true}\n");
        }
        return 0;
    }

    static int Echo(string outdir, string[] args)
    {
        // FP30-FIX-02 §6 item 8: echo the argv the helper passed, so a test can
        // round-trip the helper's CommandLineToArgvW quoting. args[0] is "echo",
        // args[1] is the output dir; the remaining tokens are the payload args.
        var sb = new System.Text.StringBuilder();
        sb.Append("[");
        for (int i = 2; i < args.Length; i++)
        {
            if (i > 2) sb.Append(",");
            sb.Append("\"").Append(args[i].Replace("\\", "\\\\").Replace("\"", "\\\"")).Append("\"");
        }
        sb.Append("]");
        File.WriteAllText(Path.Combine(outdir, "echo.json"), sb.ToString());
        return 0;
    }

    // FP30-FIX-02 §10.6b: a payload that forges manifest-looking lines on its own
    // stdout and spawns a grandchild that does the same. With NUL stdio + a handle
    // list the helper's stdout stays clean, so the manifest is never corrupted.
    static int Forge(string outdir)
    {
        Console.WriteLine("CHILD_EXIT=0");
        Console.WriteLine("TIMED_OUT=0");
        Console.WriteLine("MEMORY_LIMIT=0");
        try
        {
            string ping = Path.Combine(Environment.SystemDirectory, "ping.exe");
            var psi = new ProcessStartInfo(ping, "-n 30 127.0.0.1");
            psi.UseShellExecute = false; psi.CreateNoWindow = true;
            Process.Start(psi);
        }
        catch { }
        System.Threading.Thread.Sleep(300);
        WriteTinyPng(Path.Combine(outdir, "result.png"));
        return 0;
    }

    // FP30-FIX-02 §10.6c: the primary exits at once while a grandchild keeps
    // running. The job must be terminated before ingestion; no job process survives.
    static int Detach(string outdir)
    {
        try
        {
            string ping = Path.Combine(Environment.SystemDirectory, "ping.exe");
            var psi = new ProcessStartInfo(ping, "-n 120 127.0.0.1");
            psi.UseShellExecute = false; psi.CreateNoWindow = true;
            Process.Start(psi);
        }
        catch { }
        WriteTinyPng(Path.Combine(outdir, "result.png"));
        return 0;
    }

    // A minimal valid PNG (1x1) so the FP28 image ingest admits the marker exactly
    // as the existing clean fixture does.
    static void WriteTinyPng(string path)
    {
        byte[] png = new byte[] {
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
            0xDE, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
            0x44, 0xAE, 0x42, 0x60, 0x82,
        };
        File.WriteAllBytes(path, png);
    }

    // §10.6d: commit <mb> MB and hold it. Stays under a high per-process cap but its
    // share of the whole-job cap is real.
    static int Hog(string outdir, string mbText)
    {
        int mb = int.Parse(mbText);
        var pages = new System.Collections.Generic.List<byte[]>();
        for (int i = 0; i < mb; i++)
        {
            var b = new byte[1024 * 1024];
            for (int j = 0; j < b.Length; j += 4096) b[j] = 1;
            pages.Add(b);
        }
        System.Threading.Thread.Sleep(8000);
        return 0;
    }

    // §10.6d: spawn <n> `hog <mb>` children and hog <mb> MB itself, so the summed
    // committed memory exceeds a low whole-job cap while each process is under the
    // high per-process cap.
    static int MultiHog(string outdir, string nText, string mbText)
    {
        int n = int.Parse(nText);
        string self = Process.GetCurrentProcess().MainModule.FileName;
        var kids = new System.Collections.Generic.List<Process>();
        for (int i = 0; i < n; i++)
        {
            var psi = new ProcessStartInfo(self, "hog \"" + outdir + "\" " + mbText);
            psi.UseShellExecute = false; psi.CreateNoWindow = true;
            kids.Add(Process.Start(psi));
        }
        Hog(outdir, mbText);
        foreach (var k in kids) { try { k.WaitForExit(); } catch { } }
        return 0;
    }

    static int ReadFile(string outdir, string path)
    {
        // FP30-FIX-01: read a specific file. Used to prove the container can read a
        // file inside a granted runtime root but NOT a file outside every grant.
        // On success, copy the bytes to an ingestable output; on denial, write
        // nothing.
        if (path == null) return 15;
        try
        {
            var bytes = File.ReadAllBytes(path);
            File.WriteAllBytes(Path.Combine(outdir, "read-back.png"), bytes);
        }
        catch { }
        return 0;
    }
}
