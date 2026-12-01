param([Parameter(Mandatory)][string]$Script)
$ErrorActionPreference = 'Stop'
$testScript = (Resolve-Path -LiteralPath $Script).Path
if ($testScript.Contains('"')) { throw 'Invalid script path' }
# A restricted, medium-integrity child retains the same account SID, while
# Administrators is deny-only and privileges are removed. No OS settings change.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Security.Principal;
public static class RestrictedTest {
 [StructLayout(LayoutKind.Sequential)] struct SidAttributes { public IntPtr Sid; public uint Attributes; }
 [StructLayout(LayoutKind.Sequential)] struct DefaultDacl { public IntPtr Acl; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
   public int cb; public string reserved, desktop, title;
   public uint x,y,cx,cy,xchars,ychars,fill,flags; public short show,reserved2;
   public IntPtr reservedPtr,stdin,stdout,stderr;
 }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public uint pid,tid; }
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr h,out uint exit);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr h,uint exit);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool CreateRestrictedToken(IntPtr token,uint flags,uint count,ref SidAttributes disabled,uint delete,IntPtr privileges,uint restrict,IntPtr sids,out IntPtr result);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSidToSid(string text,out IntPtr sid);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool SetTokenInformation(IntPtr token,int info,ref SidAttributes label,uint size);
 [DllImport("advapi32.dll",EntryPoint="SetTokenInformation",SetLastError=true)] static extern bool SetDefaultDacl(IntPtr token,int info,ref DefaultDacl label,uint size);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl,uint revision,out IntPtr descriptor,out uint size);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetSecurityDescriptorDacl(IntPtr descriptor,out bool present,out IntPtr acl,out bool isDefault);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessAsUserW(IntPtr token,string app,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr env,string cwd,ref Startup start,out ProcessInfo process);
 static void Check(bool ok) { if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
 public static uint Run(string executable,string script,string cwd) {
   IntPtr original=IntPtr.Zero, restricted=IntPtr.Zero, admin=IntPtr.Zero, medium=IntPtr.Zero, descriptor=IntPtr.Zero;
   ProcessInfo child=new ProcessInfo();
   try {
     Check(OpenProcessToken(GetCurrentProcess(),0xF01FF,out original));
     Check(ConvertStringSidToSid("S-1-5-32-544",out admin));
     var disabled=new SidAttributes { Sid=admin };
     Check(CreateRestrictedToken(original,5,1,ref disabled,0,IntPtr.Zero,0,IntPtr.Zero,out restricted));
     Check(ConvertStringSidToSid("S-1-16-8192",out medium));
     var label=new SidAttributes { Sid=medium,Attributes=0x20 };
     Check(SetTokenInformation(restricted,25,ref label,(uint)(Marshal.SizeOf<SidAttributes>()+12)));
     uint size; bool present,isDefault; IntPtr acl;
     Check(ConvertStringSecurityDescriptorToSecurityDescriptorW("D:(A;;GA;;;"+WindowsIdentity.GetCurrent().User.Value+")(A;;GA;;;SY)",1,out descriptor,out size));
     Check(GetSecurityDescriptorDacl(descriptor,out present,out acl,out isDefault));
     var dacl=new DefaultDacl { Acl=acl }; Check(SetDefaultDacl(restricted,6,ref dacl,(uint)Marshal.SizeOf<DefaultDacl>()));
     var start=new Startup { cb=Marshal.SizeOf<Startup>() };
     var command=new StringBuilder("\""+executable+"\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \""+script+"\"");
     Check(CreateProcessAsUserW(restricted,executable,command,IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,cwd,ref start,out child));
     Console.WriteLine("Started restricted test process " + child.pid);
     if(WaitForSingleObject(child.process,900000)!=0) { TerminateProcess(child.process,1); throw new Exception("Restricted test exceeded 15 minutes"); }
     uint code; Check(GetExitCodeProcess(child.process,out code)); return code;
   } finally {
     if(child.thread!=IntPtr.Zero) CloseHandle(child.thread); if(child.process!=IntPtr.Zero) CloseHandle(child.process);
     if(restricted!=IntPtr.Zero) CloseHandle(restricted); if(original!=IntPtr.Zero) CloseHandle(original);
     if(admin!=IntPtr.Zero) LocalFree(admin); if(medium!=IntPtr.Zero) LocalFree(medium);
     if(descriptor!=IntPtr.Zero) LocalFree(descriptor);
   }
 }
}
'@
$processPath = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
$restrictedExitCode = [RestrictedTest]::Run($processPath, $testScript, (Split-Path -Parent $testScript))
Write-Output "Restricted test process exit: $restrictedExitCode"
if ($restrictedExitCode -ne 0) { exit 1 }
exit 0
