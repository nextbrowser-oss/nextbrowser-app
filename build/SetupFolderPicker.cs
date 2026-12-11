using System;
using System.IO;
using System.Runtime.InteropServices;

// Windows PowerShell 5.1's FolderBrowserDialog shows the legacy tree. Use the
// Explorer folder dialog so setup has the address bar, drives and New Folder.
public static class SetupFolderPicker
{
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr bindContext, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    public static string Choose(IntPtr owner, string path, string title)
    {
        var clsid = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
        var dialog = (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(clsid));
        IShellItem start = null, result = null;
        try
        {
            const uint pickFolders = 0x20, fileSystem = 0x40, noChangeDir = 0x8;
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | pickFolders | fileSystem | noChangeDir);
            dialog.SetTitle(title);
            if (Directory.Exists(path))
            {
                var iid = typeof(IShellItem).GUID;
                SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out start);
                dialog.SetFolder(start);
            }
            int hr = dialog.Show(owner);
            if (hr == unchecked((int)0x800704C7)) return null; // Cancel
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out result);
            string selected;
            result.GetDisplayName(0x80058000, out selected); // SIGDN_FILESYSPATH
            return selected;
        }
        finally
        {
            if (result != null) Marshal.ReleaseComObject(result);
            if (start != null) Marshal.ReleaseComObject(start);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
