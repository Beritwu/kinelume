// FP30-untrusted-ingest-isolation - the Windows sandbox helper (production).
//
// Mechanism (ACR-FACTORY-FP30-001 §6 item 3; spike PASS in
// docs/construction/VM-FACTORY-001/FP30-spike/RESULTS.md):
//   * a Job Object enforces JOB_OBJECT_LIMIT_PROCESS_MEMORY (per-process memory
//     cap), JOB_OBJECT_LIMIT_JOB_MEMORY (WHOLE-JOB committed memory,
//     FP30-FIX-02 §6 item 4), JOB_OBJECT_LIMIT_ACTIVE_PROCESS (process-count cap)
//     and JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (deterministic tree kill);
//   * an AppContainer with NO capabilities denies all network (no internetClient)
//     and makes the filesystem deny-by-default (writes only to the granted output
//     directory; reads only to the granted input directory and the public system
//     directories the runtime needs to load).
//
// `run` grants the AppContainer SID read+execute on the input directory and the
// payload's own directory, and modify on the output directory, launches the
// payload inside the container with its stdio on NUL and an explicit inheritable
// handle list (FP30-FIX-02 §6 item 3), waits up to <timeoutMs>, terminates the
// job, waits until the job reports zero active processes, and only then reports a
// line-oriented manifest on stdout:
//   AC_SID=... CHILD_PID=... CHILD_EXIT=... TIMED_OUT=0|1 MEMORY_LIMIT=0|1
//   PEAK_PROCESS_MEMORY=... PEAK_JOB_MEMORY=... MANIFEST_END=1
// The terminal `MANIFEST_END=1` sentinel (FP30-FIX-02 §6 item 2) closes the
// manifest so a payload that writes manifest-looking lines to its own stdout
// cannot forge an accept. On a mechanism failure it prints MECHANISM_ERROR=<msg>
// and exits non-zero WITHOUT a manifest; `Main` is wrapped so even an unexpected
// exception becomes a clean MECHANISM_ERROR rather than a CLR crash
// (FP30-FIX-02 §6 item 8).
//
// FP30-FIX-01: `run` also accepts repeated `--root <dir>` options between the
// output directory and the payload. Each is a host-configured decoder RUNTIME
// ROOT (never caller- or model-supplied; the TypeScript host validates it before
// this helper ever runs); the helper grants the container read+execute on each,
// and NEVER write. This is what lets an interpreted decoder (kinocut's Python
// venv and its base interpreter) start inside the deny-by-default container.
//
// FP30-FIX-02 also adds `--job-mem <mb>` (the whole-job committed-memory cap,
// host-only) and revokes every ACE it added after the job is gone
// (FP30-FIX-02 §6 item 6; per-job lifecycle chosen by spike S1).
//
// FP29-FIX-01 (ACR-FACTORY-FP29-FIX-01-001, APPROVED 2026-10-24): every `icacls`
// the helper starts is a member of an independent, killable ACL Job Object
// (KILL_ON_JOB_CLOSE), so killing the helper, or an expired budget, leaves no
// running ACL change. Each ACL phase has its own budget: `--grant-budget <ms>`
// for the grant phase of `run` (default 90 s) and `--budget <ms>` for `revoke`
// (default 90 s). The 120 s `<timeoutMs>` limit of the sandboxed child is
// unchanged and is not shared with them. A phase that expires prints
// `MECHANISM_ERROR=ACL_GRANT_TIMEOUT` or `ACL_REVOKE_TIMEOUT`, kills the whole
// icacls tree, never launches a child and exits non-zero. `--recovery <file>` is a
// write-ahead record of runtime-root grants (PENDING, GRANTED, REVOKED; each tagged
// with a lifetime). `--lifetime temporary|persistent` tags a grant; `revoke`
// releases temporary grants only and never a persistent one.
//
// Compiled with the in-box csc.exe (C# 5); see build.ps1. This is a host
// executable, never caller-controlled (I-1/I-2).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class SandboxHelper
{
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong a, b, c, d, e, f; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid, Capabilities; public uint CapabilityCount, Reserved; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public uint cb;
        public string lpReserved, lpDesktop, lpTitle;
        public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public ushort wShowWindow, cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct FILE_ATTRIBUTE_TAG_INFO { public uint FileAttributes, ReparseTag; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attr, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint len);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint len, out uint returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info, uint len, out uint returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint count, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, uint count, uint flags, ref UIntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, UIntPtr attr, IntPtr value, UIntPtr size, IntPtr prev, IntPtr retSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string app, string cmdline, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr h);

    // FP30-FIX-02 §6 item 3: inheritable NUL stdio handles.
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    // FP30-FIX-02 §6 item 6: verify a directory handle is not a reparse point and
    // its final path equals the validated canonical path.
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(IntPtr handle, int cls, out FILE_ATTRIBUTE_TAG_INFO info, uint size);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(IntPtr handle, StringBuilder path, uint len, uint flags);

    const int JobObjectBasicAccountingInformation = 1;
    const int JobObjectExtendedLimitInformation = 9;
    const int FileAttributeTagInfo = 9;
    const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x100;
    const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x200;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x8;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
    const uint GENERIC_READ = 0x80000000;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 0x1;
    const uint FILE_SHARE_WRITE = 0x2;
    const uint FILE_SHARE_DELETE = 0x4;
    const uint OPEN_EXISTING = 3;
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
    const uint HANDLE_FLAG_INHERIT = 0x1;
    const uint WAIT_TIMEOUT = 0x102;
    const uint WAIT_OBJECT_0 = 0x0;
    // FP29-FIX-01: ACL phase budgets (owner-set 2026-10-24). The per-job revoke after
    // the manifest is best-effort and bounded by its own cap, below the host slack.
    const int DEFAULT_GRANT_BUDGET_MS = 90000;
    const int DEFAULT_REVOKE_BUDGET_MS = 90000;
    const int JOB_REVOKE_BUDGET_MS = 30000;
    const int ICACLS_TIMED_OUT = -2;
    const int ICACLS_FAILED = -1;
    static IntPtr aclJob = IntPtr.Zero;
    static string recoveryPath = null;
    static readonly UIntPtr PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = new UIntPtr(0x20009);
    static readonly UIntPtr PROC_THREAD_ATTRIBUTE_HANDLE_LIST = new UIntPtr(0x20002);

    static IntPtr GetSid(string name)
    {
        IntPtr sid;
        if (CreateAppContainerProfile(name, name, "FP30", IntPtr.Zero, 0, out sid) == 0) return sid;
        if (DeriveAppContainerSidFromAppContainerName(name, out sid) == 0) return sid;
        return IntPtr.Zero;
    }

    static string SidString(IntPtr sid)
    {
        IntPtr s; ConvertSidToStringSid(sid, out s); return Marshal.PtrToStringUni(s);
    }

    // FP29-FIX-01: the independent ACL Job. Every icacls the helper starts joins it,
    // so a killed helper (the job handle closes: KILL_ON_JOB_CLOSE) or an expired
    // budget (KillAclJob) leaves no running ACL change. It is NOT the sandbox job.
    static bool EnsureAclJob()
    {
        if (aclJob != IntPtr.Zero) return true;
        IntPtr j = CreateJobObject(IntPtr.Zero, null);
        if (j == IntPtr.Zero) return false;
        var li = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(j, JobObjectExtendedLimitInformation, ref li,
            (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
        { CloseHandle(j); return false; }
        aclJob = j;
        return true;
    }

    // Terminate every process in the ACL job and wait (bounded) until it is empty.
    static void KillAclJob()
    {
        if (aclJob == IntPtr.Zero) return;
        TerminateJobObject(aclJob, 1);
        for (int i = 0; i < 250; i++)
        {
            var acct = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
            uint aret = 0;
            if (QueryInformationJobObject(aclJob, JobObjectBasicAccountingInformation, ref acct,
                (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)), out aret)
                && acct.ActiveProcesses == 0) return;
            System.Threading.Thread.Sleep(20);
        }
    }

    static string IcaclsExe()
    {
        return Path.Combine(Environment.SystemDirectory, "icacls.exe");
    }

    // Run icacls inside the ACL job against a phase budget. Returns its exit code,
    // ICACLS_TIMED_OUT when the phase budget is exhausted (the whole icacls tree has
    // then been killed), or ICACLS_FAILED when it could not be started or contained.
    static int RunIcacls(string args, bool capture, out string output, Stopwatch phase, int budgetMs)
    {
        output = "";
        long remaining = budgetMs - phase.ElapsedMilliseconds;
        if (remaining <= 0) return ICACLS_TIMED_OUT;
        if (!EnsureAclJob()) return ICACLS_FAILED;
        var psi = new ProcessStartInfo(IcaclsExe(), args);
        psi.UseShellExecute = false; psi.CreateNoWindow = true;
        if (capture) psi.RedirectStandardOutput = true;
        using (var p = Process.Start(psi))
        {
            if (!AssignProcessToJobObject(aclJob, p.Handle) && !p.HasExited)
            {
                try { p.Kill(); } catch { }
                return ICACLS_FAILED;
            }
            var sb = new StringBuilder();
            if (capture)
            {
                p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null) { lock (sb) { sb.AppendLine(e.Data); } }
                };
                p.BeginOutputReadLine();
            }
            if (!p.WaitForExit((int)Math.Min(remaining, (long)int.MaxValue)))
            {
                KillAclJob();
                try { p.WaitForExit(5000); } catch { }
                return ICACLS_TIMED_OUT;
            }
            p.WaitForExit(); // flush the asynchronous output
            if (capture) { lock (sb) { output = sb.ToString(); } }
            return p.ExitCode;
        }
    }

    // Grant `perms` to the SID; return the icacls exit code (FP30-FIX-02 §6 item 6:
    // every icacls exit code is checked) or ICACLS_TIMED_OUT / ICACLS_FAILED.
    static int Icacls(string dir, string sid, string perms, bool recurse, Stopwatch phase, int budgetMs)
    {
        string args = "\"" + dir + "\" /grant *" + sid + ":" + perms + (recurse ? " /T" : "") + " /Q";
        string unused;
        return RunIcacls(args, false, out unused, phase, budgetMs);
    }

    // Remove every ACE for the SID from `dir` (recursive when asked). Returns the
    // icacls exit code, ICACLS_TIMED_OUT or ICACLS_FAILED; callers that need certainty
    // (the `revoke` command) check it, while the post-job best-effort path ignores it.
    static int IcaclsRevoke(string dir, string sid, bool recurse, Stopwatch phase, int budgetMs)
    {
        try
        {
            string args = "\"" + dir + "\" /remove:g *" + sid + (recurse ? " /T" : "") + " /Q";
            string unused;
            return RunIcacls(args, false, out unused, phase, budgetMs);
        }
        catch { return ICACLS_FAILED; }
    }

    // 1 when the directory ACL lists the SID, 0 when it does not, else
    // ICACLS_TIMED_OUT / ICACLS_FAILED.
    static int IcaclsHasSid(string dir, string sid, Stopwatch phase, int budgetMs)
    {
        string output;
        int rc = RunIcacls("\"" + dir + "\"", true, out output, phase, budgetMs);
        if (rc == ICACLS_TIMED_OUT) return ICACLS_TIMED_OUT;
        if (rc == ICACLS_FAILED) return ICACLS_FAILED;
        return output.IndexOf(sid, StringComparison.OrdinalIgnoreCase) >= 0 ? 1 : 0;
    }

    // FP29-FIX-01: the write-ahead grant record (ACR section 6 items 9 and 12). One
    // line per event: STATE<TAB>LIFETIME<TAB>SID<TAB>DIRECTORY. Replaying the file
    // gives the last state per (SID, directory); REVOKED removes the entry. The host
    // owns the file (under its staging root); a missing path means "no record".
    static bool RecordLine(string state, string lifetime, string sid, string dir)
    {
        if (recoveryPath == null) return true;
        try
        {
            File.AppendAllText(recoveryPath, state + "\t" + lifetime + "\t" + sid + "\t" + dir + "\n", new UTF8Encoding(false));
            return true;
        }
        catch { return false; }
    }

    static string CanonicalDir(string dir)
    {
        try { return Path.GetFullPath(dir).TrimEnd('\\'); } catch { return dir; }
    }

    // Replay the record for one SID: directory -> {state, lifetime}.
    static Dictionary<string, string[]> LoadRecord(string sid)
    {
        var map = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        if (recoveryPath == null || !File.Exists(recoveryPath)) return map;
        try
        {
            foreach (string line in File.ReadAllLines(recoveryPath, Encoding.UTF8))
            {
                string[] f = line.Split('\t');
                if (f.Length < 4 || f[2] != sid) continue;
                string dir = string.Join("\t", f, 3, f.Length - 3);
                if (f[0] == "REVOKED") map.Remove(dir);
                else if (f[0] == "PENDING" || f[0] == "GRANTED") map[dir] = new string[] { f[0], f[1] };
            }
        }
        catch { }
        return map;
    }

    // FP30-FIX-02 §6 item 6: open the directory with a handle (no reparse follow),
    // refuse a reparse point, and verify its final path equals the validated
    // canonical path. Returns false on any violation.
    static bool DirectoryHandleIsSafe(string dir)
    {
        IntPtr h = CreateFile(dir, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (h == new IntPtr(-1)) return false;
        try
        {
            FILE_ATTRIBUTE_TAG_INFO tag;
            if (!GetFileInformationByHandleEx(h, FileAttributeTagInfo, out tag, (uint)Marshal.SizeOf(typeof(FILE_ATTRIBUTE_TAG_INFO))))
                return false;
            if ((tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return false;
            var sb = new StringBuilder(1024);
            uint n = GetFinalPathNameByHandle(h, sb, (uint)sb.Capacity, 0);
            if (n == 0 || n >= sb.Capacity) return false;
            string finalPath = sb.ToString();
            if (finalPath.StartsWith("\\\\?\\")) finalPath = finalPath.Substring(4);
            string canonical = System.IO.Path.GetFullPath(dir);
            return string.Equals(finalPath.TrimEnd('\\'), canonical.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }
        finally { CloseHandle(h); }
    }

    // FP30-FIX-02 §6 item 8: CommandLineToArgvW inverse quoting.
    static string QuoteArg(string argument)
    {
        if (argument.Length != 0 && argument.IndexOf(' ') < 0 && argument.IndexOf('\t') < 0 && argument.IndexOf('"') < 0)
            return argument;
        var sb = new StringBuilder();
        sb.Append('"');
        for (int i = 0; i < argument.Length; i++)
        {
            int backslashes = 0;
            while (i < argument.Length && argument[i] == '\\') { backslashes++; i++; }
            if (i == argument.Length) { sb.Append('\\', backslashes * 2); break; }
            if (argument[i] == '"') { sb.Append('\\', backslashes * 2 + 1); sb.Append('"'); }
            else { sb.Append('\\', backslashes); sb.Append(argument[i]); }
        }
        sb.Append('"');
        return sb.ToString();
    }

    static int Main(string[] args)
    {
        // FP30-FIX-02 §6 item 8: any exception is a clean MECHANISM_ERROR, never a
        // CLR crash, and never a manifest.
        try { return Run(args); }
        catch (Exception e)
        {
            Console.WriteLine("MECHANISM_ERROR=" + e.GetType().Name + ": " + e.Message);
            return 90;
        }
    }

    static int Run(string[] args)
    {
        const string usage = "usage: run <sidName> <memMB> <procLimit> <timeoutMs> <indir> <outdir> [--job-mem <mb>] [--grant-budget <ms>] [--recovery <file>] [--lifetime temporary|persistent] [--root <dir> ...] <app> <arg...> | revoke <sidName> [--budget <ms>] [--recovery <file>] <dir...>";
        if (args.Length < 3)
        { Console.WriteLine("MECHANISM_ERROR=" + usage); return 2; }
        if (args[0] == "revoke")
        {
            // FP30-FIX-02 §6 item 6 (spike S1 selected host-lifecycle revoke after
            // per-job revoke measured far outside the budget): revoke the container
            // SID from every directory the host recorded (runtime roots).
            // FP29-FIX-01: the whole revoke is one phase with its own budget; every
            // icacls is killable; a grant tagged `persistent` in the record is never
            // revoked here; the record's own pending and granted temporary entries
            // are revoked with the host's directories.
            string rname = args[1];
            int rbudget = DEFAULT_REVOKE_BUDGET_MS;
            int ri = 2;
            while (ri + 1 < args.Length && (args[ri] == "--budget" || args[ri] == "--recovery"))
            {
                if (args[ri] == "--budget")
                {
                    if (!int.TryParse(args[ri + 1], out rbudget) || rbudget <= 0)
                    { Console.WriteLine("MECHANISM_ERROR=--budget out of range"); return 2; }
                }
                else recoveryPath = args[ri + 1];
                ri += 2;
            }
            IntPtr rsid = GetSid(rname);
            if (rsid == IntPtr.Zero) { Console.WriteLine("MECHANISM_ERROR=AppContainer profile unavailable"); return 5; }
            string rsidStr = SidString(rsid);
            var record = LoadRecord(rsidStr);
            var targets = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = ri; i < args.Length; i++)
                if (seen.Add(CanonicalDir(args[i]))) targets.Add(args[i]);
            foreach (var entry in record)
                if (seen.Add(CanonicalDir(entry.Key))) targets.Add(entry.Key);
            var revokePhase = Stopwatch.StartNew();
            int revoked = 0, skipped = 0;
            foreach (string dir in targets)
            {
                string[] rec;
                string key = CanonicalDir(dir);
                bool recorded = record.TryGetValue(key, out rec) || record.TryGetValue(dir, out rec);
                if (recorded && rec[1] == "persistent") { skipped++; continue; }
                if (!System.IO.Directory.Exists(dir))
                { if (recorded) RecordLine("REVOKED", rec[1], rsidStr, key); continue; } // already gone; no ACE can persist here
                if (!DirectoryHandleIsSafe(dir))
                { Console.WriteLine("MECHANISM_ERROR=revoke target is a reparse point / non-canonical: " + dir); return 3; }
                int has = IcaclsHasSid(dir, rsidStr, revokePhase, rbudget);
                if (has == ICACLS_TIMED_OUT)
                { Console.WriteLine("MECHANISM_ERROR=ACL_REVOKE_TIMEOUT: the revoke phase exceeded " + rbudget + " ms at " + dir); return 12; }
                if (has == ICACLS_FAILED)
                { Console.WriteLine("MECHANISM_ERROR=icacls listing failed on " + dir); return 5; }
                // An UNRECORDED directory without the SID has nothing to revoke (cheap path). A
                // RECORDED one is an unconfirmed entry (PENDING or GRANTED): a revoke that was
                // killed or timed out removes the root's own ACE first and can leave the
                // children's, so the recursive removal is finished even when the root no
                // longer lists the SID, and only then is the entry confirmed REVOKED.
                if (has == 0 && !recorded) continue;
                int rrc = IcaclsRevoke(dir, rsidStr, true, revokePhase, rbudget);
                if (rrc == ICACLS_TIMED_OUT)
                { Console.WriteLine("MECHANISM_ERROR=ACL_REVOKE_TIMEOUT: the revoke phase exceeded " + rbudget + " ms at " + dir); return 12; }
                if (rrc != 0) { Console.WriteLine("MECHANISM_ERROR=icacls revoke failed " + rrc + " on " + dir); return 5; }
                RecordLine("REVOKED", recorded ? rec[1] : "temporary", rsidStr, key);
                revoked++;
            }
            Console.WriteLine("REVOKED=" + revoked);
            Console.WriteLine("SKIPPED_PERSISTENT=" + skipped);
            return 0;
        }
        if (args.Length < 8 || args[0] != "run")
        { Console.WriteLine("MECHANISM_ERROR=" + usage); return 2; }
        string name = args[1];
        long memMb, jobMemMb;
        uint procLimit;
        int timeoutMs;
        if (!long.TryParse(args[2], out memMb) || memMb <= 0 || memMb > 1024 * 1024)
        { Console.WriteLine("MECHANISM_ERROR=memMB out of range"); return 2; }
        if (!uint.TryParse(args[3], out procLimit) || procLimit == 0 || procLimit > ushort.MaxValue)
        { Console.WriteLine("MECHANISM_ERROR=procLimit out of range"); return 2; }
        if (!int.TryParse(args[4], out timeoutMs) || timeoutMs <= 0)
        { Console.WriteLine("MECHANISM_ERROR=timeoutMs out of range"); return 2; }
        string indir = args[5], outdir = args[6];
        jobMemMb = memMb;
        int grantBudgetMs = DEFAULT_GRANT_BUDGET_MS;
        string lifetime = "temporary";

        var roots = new System.Collections.Generic.List<string>();
        int cursor = 7;
        while (cursor < args.Length)
        {
            if (args[cursor] == "--root")
            {
                if (cursor + 1 >= args.Length) { Console.WriteLine("MECHANISM_ERROR=--root requires a directory"); return 2; }
                roots.Add(args[cursor + 1]); cursor += 2;
            }
            else if (args[cursor] == "--grant-budget")
            {
                if (cursor + 1 >= args.Length) { Console.WriteLine("MECHANISM_ERROR=--grant-budget requires a value"); return 2; }
                if (!int.TryParse(args[cursor + 1], out grantBudgetMs) || grantBudgetMs <= 0)
                { Console.WriteLine("MECHANISM_ERROR=--grant-budget out of range"); return 2; }
                cursor += 2;
            }
            else if (args[cursor] == "--recovery")
            {
                if (cursor + 1 >= args.Length) { Console.WriteLine("MECHANISM_ERROR=--recovery requires a file"); return 2; }
                recoveryPath = args[cursor + 1]; cursor += 2;
            }
            else if (args[cursor] == "--lifetime")
            {
                if (cursor + 1 >= args.Length) { Console.WriteLine("MECHANISM_ERROR=--lifetime requires a value"); return 2; }
                lifetime = args[cursor + 1];
                if (lifetime != "temporary" && lifetime != "persistent")
                { Console.WriteLine("MECHANISM_ERROR=--lifetime must be temporary or persistent"); return 2; }
                cursor += 2;
            }
            else if (args[cursor] == "--job-mem")
            {
                if (cursor + 1 >= args.Length) { Console.WriteLine("MECHANISM_ERROR=--job-mem requires a value"); return 2; }
                if (!long.TryParse(args[cursor + 1], out jobMemMb) || jobMemMb <= 0 || jobMemMb > 1024 * 1024)
                { Console.WriteLine("MECHANISM_ERROR=--job-mem out of range"); return 2; }
                cursor += 2;
            }
            else break;
        }
        if (jobMemMb < memMb) { Console.WriteLine("MECHANISM_ERROR=--job-mem smaller than the per-process cap"); return 2; }
        if (cursor >= args.Length) { Console.WriteLine("MECHANISM_ERROR=" + usage); return 2; }
        string app = args[cursor];

        // Build the command line with the documented Windows quoting rules.
        var cmd = new StringBuilder();
        cmd.Append(QuoteArg(app));
        for (int i = cursor + 1; i < args.Length; i++) { cmd.Append(' '); cmd.Append(QuoteArg(args[i])); }
        string cmdline = cmd.ToString();

        // FP30-FIX-02 §6 item 6: refuse a reparse-point / non-canonical directory
        // before granting anything (the grant is path-based icacls; this guards the
        // swap race the node calls out).
        foreach (string d in new string[] { indir, outdir }) {
            if (!System.IO.Directory.Exists(d)) { Console.WriteLine("MECHANISM_ERROR=directory does not exist: " + d); return 3; }
            if (!DirectoryHandleIsSafe(d)) { Console.WriteLine("MECHANISM_ERROR=directory is a reparse point or non-canonical: " + d); return 3; }
        }

        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) { Console.WriteLine("MECHANISM_ERROR=CreateJobObject failed " + Marshal.GetLastWin32Error()); return 3; }

        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_JOB_MEMORY
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        info.BasicLimitInformation.ActiveProcessLimit = procLimit;
        info.ProcessMemoryLimit = new UIntPtr((ulong)memMb * 1024 * 1024);
        info.JobMemoryLimit = new UIntPtr((ulong)jobMemMb * 1024 * 1024);
        int ilen = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, (uint)ilen))
        { Console.WriteLine("MECHANISM_ERROR=SetInformationJobObject failed " + Marshal.GetLastWin32Error()); CloseHandle(job); return 4; }

        IntPtr sid = GetSid(name);
        if (sid == IntPtr.Zero) { Console.WriteLine("MECHANISM_ERROR=AppContainer profile unavailable"); CloseHandle(job); return 5; }
        string sidStr = SidString(sid);

        // Per-job grants. Every icacls exit code is checked; a failure aborts before
        // the child is launched (FP30-FIX-02 §6 item 6). FP29-FIX-01: the whole grant
        // phase (including the runtime-root listing and grants) runs against ONE budget
        // of its own, separate from the sandboxed child's timeoutMs; every icacls is in
        // the killable ACL job, an expired budget kills the tree, launches no child and
        // exits non-zero.
        var granted = new System.Collections.Generic.List<string[]>();
        var grantPhase = Stopwatch.StartNew();
        int rc = Icacls(indir, sidStr, "(OI)(CI)RX", true, grantPhase, grantBudgetMs);
        if (rc == ICACLS_TIMED_OUT) { return GrantTimeout(indir, grantBudgetMs, granted, sidStr, job); }
        if (rc != 0) { Console.WriteLine("MECHANISM_ERROR=icacls input failed " + rc); CloseHandle(job); return 5; }
        granted.Add(new string[] { indir, "1" });
        rc = Icacls(outdir, sidStr, "(OI)(CI)M", true, grantPhase, grantBudgetMs);
        if (rc == ICACLS_TIMED_OUT) { return GrantTimeout(outdir, grantBudgetMs, granted, sidStr, job); }
        if (rc != 0) { Console.WriteLine("MECHANISM_ERROR=icacls output failed " + rc); CloseHandle(job); RevokeAll(granted, sidStr); return 5; }
        granted.Add(new string[] { outdir, "1" });

        // FP30-FIX-02 §6 item 7: narrow the app-directory grant to the directory
        // itself (non-recursive). The payload's DLLs and packages live under the
        // host-configured runtimeRoots, so recursion is not needed here.
        string appDir = System.IO.Path.GetDirectoryName(app);
        if (System.IO.Directory.Exists(appDir))
        {
            if (!DirectoryHandleIsSafe(appDir)) { Console.WriteLine("MECHANISM_ERROR=app directory is a reparse point: " + appDir); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
            rc = Icacls(appDir, sidStr, "(OI)(CI)RX", false, grantPhase, grantBudgetMs);
            if (rc == ICACLS_TIMED_OUT) { return GrantTimeout(appDir, grantBudgetMs, granted, sidStr, job); }
            if (rc != 0) { Console.WriteLine("MECHANISM_ERROR=icacls app-dir failed " + rc); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
            granted.Add(new string[] { appDir, "0" });
        }

        for (int r = 0; r < roots.Count; r++)
        {
            if (!System.IO.Directory.Exists(roots[r]))
            { Console.WriteLine("MECHANISM_ERROR=runtime root is not an existing directory: " + roots[r]); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
            if (!DirectoryHandleIsSafe(roots[r]))
            { Console.WriteLine("MECHANISM_ERROR=runtime root is a reparse point / non-canonical: " + roots[r]); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
            int has = IcaclsHasSid(roots[r], sidStr, grantPhase, grantBudgetMs);
            if (has == ICACLS_TIMED_OUT) { return GrantTimeout(roots[r], grantBudgetMs, granted, sidStr, job); }
            if (has == ICACLS_FAILED) { Console.WriteLine("MECHANISM_ERROR=icacls listing failed on " + roots[r]); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
            if (has == 0)
            {
                // Write-ahead: a grant the helper cannot record is not attempted
                // (a killed or timed-out grant is then always recoverable).
                string canonicalRoot = CanonicalDir(roots[r]);
                if (!RecordLine("PENDING", lifetime, sidStr, canonicalRoot))
                { Console.WriteLine("MECHANISM_ERROR=GRANT_RECORD_UNWRITABLE: " + recoveryPath); RevokeAll(granted, sidStr); CloseHandle(job); return 13; }
                rc = Icacls(roots[r], sidStr, "(OI)(CI)RX", true, grantPhase, grantBudgetMs);
                if (rc == ICACLS_TIMED_OUT) { return GrantTimeout(roots[r], grantBudgetMs, granted, sidStr, job); }
                if (rc != 0) { Console.WriteLine("MECHANISM_ERROR=icacls runtime root failed " + rc); RevokeAll(granted, sidStr); CloseHandle(job); return 5; }
                RecordLine("GRANTED", lifetime, sidStr, canonicalRoot);
                // FP30-FIX-02 §6 item 6 / spike S1: the runtime-root grant is CACHED
                // across jobs (a recursive /T over the venv and the uv interpreter
                // costs ~89 s to add and ~149 s to revoke; per-job revoke is far
                // outside the node's budget). It is NOT in `granted`; the host
                // lifecycle owns it: `dispose()` runs the helper `revoke` command
                // and createIsolationHost sweeps the stale SID at startup. A grant
                // tagged `persistent` is never released by either.
            }
        }

        SECURITY_CAPABILITIES caps = new SECURITY_CAPABILITIES();
        caps.AppContainerSid = sid; caps.Capabilities = IntPtr.Zero; caps.CapabilityCount = 0;
        int capsSize = Marshal.SizeOf(typeof(SECURITY_CAPABILITIES));
        IntPtr capsPtr = Marshal.AllocHGlobal(capsSize);
        Marshal.StructureToPtr(caps, capsPtr, false);

        // FP30-FIX-02 §6 item 3: an inheritable NUL handle for stdin/stdout/stderr,
        // and an explicit handle list so ONLY those reach the child. The child's
        // stdout is NUL, so it can never write to the helper's manifest channel.
        IntPtr nulIn = OpenNul();
        IntPtr nulOut = OpenNul();
        IntPtr nulErr = OpenNul();
        if (nulIn == new IntPtr(-1) || nulOut == new IntPtr(-1) || nulErr == new IntPtr(-1))
        {
            Console.WriteLine("MECHANISM_ERROR=CreateFile(NUL) failed " + Marshal.GetLastWin32Error());
            RevokeAll(granted, sidStr); CloseHandle(job); return 6;
        }

        UIntPtr asize = UIntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref asize);
        IntPtr alist = Marshal.AllocHGlobal((int)asize.ToUInt64());
        InitializeProcThreadAttributeList(alist, 2, 0, ref asize);
        bool attrsOk = UpdateProcThreadAttribute(alist, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, capsPtr, (UIntPtr)capsSize, IntPtr.Zero, IntPtr.Zero);

        IntPtr handleArray = Marshal.AllocHGlobal(IntPtr.Size * 3);
        Marshal.WriteIntPtr(handleArray, 0, nulIn);
        Marshal.WriteIntPtr(handleArray, IntPtr.Size, nulOut);
        Marshal.WriteIntPtr(handleArray, IntPtr.Size * 2, nulErr);
        attrsOk = attrsOk && UpdateProcThreadAttribute(alist, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handleArray,
            new UIntPtr((ulong)(IntPtr.Size * 3)), IntPtr.Zero, IntPtr.Zero);
        if (!attrsOk)
        {
            Console.WriteLine("MECHANISM_ERROR=UpdateProcThreadAttribute failed " + Marshal.GetLastWin32Error());
            RevokeAll(granted, sidStr); CloseHandle(nulIn); CloseHandle(nulOut); CloseHandle(nulErr); CloseHandle(job); return 6;
        }

        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = nulIn; si.StartupInfo.hStdOutput = nulOut; si.StartupInfo.hStdError = nulErr;
        si.lpAttributeList = alist;

        PROCESS_INFORMATION pi;
        uint flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED;
        // bInheritHandles=true is required for the handle list to take effect; the
        // list restricts inheritance to exactly the three NUL handles.
        if (!CreateProcess(null, cmdline, IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, outdir, ref si, out pi))
        {
            Console.WriteLine("MECHANISM_ERROR=CreateProcess failed " + Marshal.GetLastWin32Error());
            RevokeAll(granted, sidStr); CloseHandle(nulIn); CloseHandle(nulOut); CloseHandle(nulErr); DeleteProcThreadAttributeList(alist); CloseHandle(job); return 7;
        }

        if (!AssignProcessToJobObject(job, pi.hProcess))
        {
            Console.WriteLine("MECHANISM_ERROR=AssignProcessToJobObject failed " + Marshal.GetLastWin32Error());
            TerminateJobObject(job, 1); RevokeAll(granted, sidStr); CloseHandle(nulIn); CloseHandle(nulOut); CloseHandle(nulErr); CloseHandle(pi.hProcess); CloseHandle(pi.hThread); DeleteProcThreadAttributeList(alist); CloseHandle(job); return 8;
        }

        // The SID and PID are printed BEFORE ResumeThread (the child is not running).
        Console.WriteLine("AC_SID=" + sidStr);
        Console.WriteLine("CHILD_PID=" + pi.dwProcessId);
        Console.Out.Flush();
        ResumeThread(pi.hThread);

        uint wait = WaitForSingleObject(pi.hProcess, (uint)timeoutMs);
        bool timedOut = (wait == WAIT_TIMEOUT);
        uint code = 0;
        if (!timedOut) GetExitCodeProcess(pi.hProcess, out code);

        // Read the peak counters BEFORE terminating the job.
        const ulong MEMORY_LIMIT_TOLERANCE_BYTES = 2 * 1024 * 1024;
        var qinfo = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        uint returned = 0;
        ulong peakProcess = 0, peakJob = 0;
        bool memoryLimit = false;
        if (QueryInformationJobObject(job, JobObjectExtendedLimitInformation, ref qinfo, (uint)ilen, out returned))
        {
            peakProcess = qinfo.PeakProcessMemoryUsed.ToUInt64();
            peakJob = qinfo.PeakJobMemoryUsed.ToUInt64();
            memoryLimit = peakProcess + MEMORY_LIMIT_TOLERANCE_BYTES >= info.ProcessMemoryLimit.ToUInt64()
                || peakJob + MEMORY_LIMIT_TOLERANCE_BYTES >= info.JobMemoryLimit.ToUInt64();
        }

        // FP30-FIX-02 §6 item 3: terminate the whole job and CONFIRM it is empty
        // before publishing the manifest. The child (and any grandchild) is dead
        // before the values are printed.
        TerminateJobObject(job, 1);
        bool empty = false;
        for (int i = 0; i < 250; i++)
        {
            var acct = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
            uint aret = 0;
            if (QueryInformationJobObject(job, JobObjectBasicAccountingInformation, ref acct, (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)), out aret))
            {
                if (acct.ActiveProcesses == 0) { empty = true; break; }
            }
            System.Threading.Thread.Sleep(20);
        }
        if (!empty)
        {
            Console.WriteLine("MECHANISM_ERROR=job could not be confirmed empty after termination");
            RevokeAll(granted, sidStr); CloseHandle(nulIn); CloseHandle(nulOut); CloseHandle(nulErr);
            CloseHandle(pi.hProcess); CloseHandle(pi.hThread); DeleteProcThreadAttributeList(alist);
            CloseHandle(job); Marshal.FreeHGlobal(capsPtr); Marshal.FreeHGlobal(handleArray);
            return 9;
        }

        Console.WriteLine("CHILD_EXIT=" + code);
        Console.WriteLine("TIMED_OUT=" + (timedOut ? "1" : "0"));
        Console.WriteLine("MEMORY_LIMIT=" + (memoryLimit ? "1" : "0"));
        Console.WriteLine("PEAK_PROCESS_MEMORY=" + peakProcess);
        Console.WriteLine("PEAK_JOB_MEMORY=" + peakJob);
        Console.WriteLine("MANIFEST_END=1");

        RevokeAll(granted, sidStr);
        CloseHandle(nulIn); CloseHandle(nulOut); CloseHandle(nulErr); CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        DeleteProcThreadAttributeList(alist); CloseHandle(job); Marshal.FreeHGlobal(capsPtr); Marshal.FreeHGlobal(handleArray);
        return 0;
    }

    // FP30-FIX-02 §6 item 3: one inheritable NUL handle (a distinct handle per
    // std stream; a duplicated handle in PROC_THREAD_ATTRIBUTE_HANDLE_LIST is
    // rejected by CreateProcess with ERROR_INVALID_PARAMETER).
    static IntPtr OpenNul()
    {
        IntPtr h = CreateFile("NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
            IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (h != new IntPtr(-1)) SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        return h;
    }

    // The grant phase budget expired: the icacls tree was killed, no child is launched.
    // Revoke what this job already granted (bounded, best-effort) and fail closed. The
    // partial runtime-root grant stays recorded as PENDING for the next sweep.
    static int GrantTimeout(string dir, int budgetMs, System.Collections.Generic.List<string[]> granted, string sidStr, IntPtr job)
    {
        Console.WriteLine("MECHANISM_ERROR=ACL_GRANT_TIMEOUT: the grant phase exceeded " + budgetMs + " ms at " + dir);
        Console.Out.Flush();
        RevokeAll(granted, sidStr);
        CloseHandle(job);
        return 11;
    }

    // Best-effort per-job revoke, bounded by its own cap and killable (FP29-FIX-01).
    static void RevokeAll(System.Collections.Generic.List<string[]> granted, string sidStr)
    {
        var phase = Stopwatch.StartNew();
        for (int i = 0; i < granted.Count; i++)
        {
            int rc = IcaclsRevoke(granted[i][0], sidStr, granted[i][1] == "1", phase, JOB_REVOKE_BUDGET_MS);
            if (rc == ICACLS_TIMED_OUT) break;
        }
    }
}
