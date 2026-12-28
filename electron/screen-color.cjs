const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(execFile);

// Only a deliberate click samples a single pixel. No screenshot, history or coordinates leave this helper.
const windows = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class PickerDpi { [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context); }'
[void][PickerDpi]::SetThreadDpiAwarenessContext([IntPtr](-4))
$form = New-Object Windows.Forms.Form
$form.Text = 'Nextbrowser Color Picker'
$form.StartPosition = 'Manual'
$form.FormBorderStyle = 'None'
$form.ShowInTaskbar = $false
$form.TopMost = $true
$form.Opacity = 0.01
$form.Bounds = [Windows.Forms.SystemInformation]::VirtualScreen
$form.Cursor = [Windows.Forms.Cursors]::Cross
$form.Add_Shown({ $form.Activate() })
$form.Add_KeyDown({ if ($_.KeyCode -eq 'Escape') { $form.Close() } })
$form.Add_MouseDown({
  if ($_.Button -eq 'Left') { $form.Tag = $form.PointToScreen($_.Location) }
  $form.Close()
})
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 30000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
try { [void]$form.ShowDialog(); $point = $form.Tag } finally { $timer.Dispose(); $form.Dispose() }
if ($null -ne $point) {
  Start-Sleep -Milliseconds 80
  $pixel = New-Object Drawing.Bitmap(1,1)
  $g = [Drawing.Graphics]::FromImage($pixel)
  try {
    $g.CopyFromScreen($point.X,$point.Y,0,0,$pixel.Size)
    $c = $pixel.GetPixel(0,0)
    '#{0:X2}{1:X2}{2:X2}' -f $c.R,$c.G,$c.B
  } finally { $g.Dispose(); $pixel.Dispose() }
}`;
let active = false;
async function pickScreenColor() {
  if (active) return null;
  active = true;
  try {
    const options = {timeout: 40000, windowsHide: true, maxBuffer: 16384};
    if (process.platform === 'win32') {
      const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const {stdout} = await run(exe, ['-NoProfile','-STA','-NonInteractive','-Command',windows], options);
      if (!stdout.trim()) return null;
      if (/^#[0-9a-f]{6}$/i.test(stdout.trim())) return stdout.trim();
    }
    throw Error('Screen color picker unavailable');
  } finally { active = false; }
}
module.exports = {pickScreenColor};
