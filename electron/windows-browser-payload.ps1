param([Parameter(Mandatory)][string]$SetupPath, [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
# NSIS ships a native plug-in called System.dll. CodeDOM must resolve the
# framework reference from the CLR, independent of the installer's directory.
$framework = [Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
Set-Location -LiteralPath $framework
[Environment]::CurrentDirectory = $framework
# Chromium mini_installer stores the complete browser as a B7 PE resource.
# Read it as data. Running setup.exe here would install into OS-wide locations.
Add-Type @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
public static class ChromiumInstallerResource {
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr FindResource(IntPtr module, string name, string type);
    [DllImport("kernel32")] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32")] static extern IntPtr LockResource(IntPtr handle);
    [DllImport("kernel32")] static extern uint SizeofResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr module);
    public static void Extract(string source, string destination) {
        var module = LoadLibraryEx(source, IntPtr.Zero, 2);
        if (module == IntPtr.Zero) throw new Win32Exception();
        try {
            var resource = FindResource(module, "CHROME.PACKED.7Z", "B7");
            if (resource == IntPtr.Zero) throw new InvalidDataException("Missing Chromium B7 payload");
            var ptr = LockResource(LoadResource(module, resource));
            int length = checked((int)SizeofResource(module, resource));
            if (ptr == IntPtr.Zero || length == 0) throw new InvalidDataException("Empty Chromium payload");
            byte[] buffer = new byte[1048576];
            using (var stream = File.Create(destination)) {
                for (int offset = 0; offset < length;) {
                    int count = Math.Min(buffer.Length, length - offset);
                    Marshal.Copy(IntPtr.Add(ptr, offset), buffer, 0, count);
                    stream.Write(buffer, 0, count);
                    offset += count;
                }
            }
        } finally { FreeLibrary(module); }
    }
}
'@
$packed = Join-Path $Destination 'chrome.packed.7z'
[ChromiumInstallerResource]::Extract($SetupPath, $packed)
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
foreach ($name in @('chrome.packed.7z', 'chrome.7z')) {
    & $tar -xf (Join-Path $Destination $name) -C $Destination
    if ($LASTEXITCODE -ne 0) { throw "Could not unpack $name (tar exit $LASTEXITCODE)" }
}
if (!(Test-Path -LiteralPath (Join-Path $Destination 'Chrome-bin\clawbrowser.exe') -PathType Leaf)) {
    throw 'The extracted Clawbrowser payload is incomplete'
}
