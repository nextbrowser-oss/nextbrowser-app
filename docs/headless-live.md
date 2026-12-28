# Local headless Live (Windows DEV experiment)

The opt-in viewer renders Clawbrowser frames in the existing Processes pane. The site still runs in its managed browser profile. No HTML, cookies, scripts or cross-origin frame tree are copied into an Electron document. This is a visual stream, not a second DOM: browser context menus, native dialogs, accessibility trees and audio are not mirrored.

## Run side by side with the default implementation

1. Build a matching nextctl with `go build -o nextctl.exe ./cmd/nbc`. Check `nextctl.exe start --help` for `--headless-live`. Version 1.2.42 does not support it. Do not pass raw browser flags or turn off verification.
2. In a new Windows shell, point `NEXTCTL_BIN` at that executable, `NEXTBROWSER_DEV_DATA_ROOT` at an isolated absolute DEV directory and set `NEXTBROWSER_HEADLESS_LIVE=1`. Start the DEV application. Use a test account and an idle, disposable Clawbrowser profile in the active workspace. Do not share the data directory with a running instance.
3. Open that profile in Processes. If it is already running with a window, restart only after checking that it is safe to interrupt it. Stopping the viewer disconnects CDP, not the managed profile. Stop the profile separately before switching back to native mode.
4. To compare, omit `NEXTBROWSER_HEADLESS_LIVE` and relaunch. Production packages, non-Windows systems and other browser runtimes keep their existing paths.

## What to check

- Open a page with an editable field and scrollable content. Type Unicode text, paste, press Space and Backspace, click and drag. Check the site receives each action once.
- Resize the split pane to a narrow width and back. Compare the page’s inner dimensions to the content rectangle below the toolbar in CSS pixels. Click a control near an edge after resizing.
- Start a fresh profile. After verification the same tab should show the Nextbrowser home page, not the browser's verification screen. Back must not expose the initial blank page. Open another tab with `+`; both tabs should show home without displaying the local start URL.
- With two old empty tabs, close the active one without selecting the other first. The remaining tab should show home, not a black surface, and the count should stay at one even during navigation. Real sites, popups, pinned launches and tabs with user history should remain untouched.
- Create, navigate, switch and close a tab; try a shortcut from the home page. Switch workspace, remove the profile or sign out and verify stale input cannot reach the old tab.
- Check that there is no separate browser window. A failed verification must not open a viewer. `node --test electron/headless-live.test.cjs electron/headless-viewport.test.cjs` covers access, lifecycle, resize, backpressure and input routing.

Main checks the active account, workspace, runtime, session, local endpoint, process and verification result. It accepts specific toolbar/input operations only. A single frame waits for decode acknowledgement and at most one newer frame is retained. On slow machines this skips intermediate pictures rather than delaying input behind a queue of old frames.
