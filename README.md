# Wakeful

Wakeful is a timer and stopwatch that uses the browser's Screen Wake Lock API to keep your display awake during a session. It stores settings and session recovery in your browser and works without an account.

## Windows download

Extract the Windows x64 ZIP and run `WakefulServer.exe`. The package includes the runtime and opens an app window in Brave, or your default browser if Brave is unavailable. Launch it again to return to the active window. Closing the last Wakeful window stops its local server. [Windows ZIP](https://feverpitch.dev/downloads/Wakeful-Windows-x64.zip) · [SHA-256](https://feverpitch.dev/downloads/Wakeful-Windows-x64.zip.sha256)

For a terminal-only session, run `.\WakefulServer.exe --no-browser --port 8775`. Press `Ctrl+C` to stop it.

## Run from source

### Python

With Python 3 installed, run this from the project folder.

```powershell
python serve.py
```

Wakeful opens at the address printed in the terminal, normally `http://127.0.0.1:8765`. Keep the tab visible and select **Start timer** or **Stopwatch**. Press `Ctrl+C` in the terminal to stop the server. The Python server uses the standard library.

On Windows, `python launch.py` opens a desktop app window in Brave or your default browser. Run it again to activate the existing session. Closing the last Wakeful page stops the desktop server after a four-second reload grace period.

The desktop launcher remembers its port in `%LOCALAPPDATA%\Wakeful\port.txt`
to keep browser preferences and session recovery on the same address.

### .NET

With the .NET 8 SDK installed, run the C# local server from the project folder.

```powershell
dotnet run --project WakefulServer.csproj
```

The build copies the four web files into `wwwroot` alongside the compiled server, so you can start it from another folder.

## Host the browser app

Serve `index.html`, `styles.css`, `app.js`, and `favicon.svg` from the same directory over HTTPS. The app uses relative asset paths, so it can run in a subdirectory such as `/wakeful/`. A visible tab in a supporting browser can request the screen wake lock. [Screen Wake Lock API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API)

## Build the Windows package

With 64-bit Python 3.11 or later and PyInstaller installed on Windows, run the packaging script from the project folder.

```powershell
python packaging/build_windows.py
```

The script writes `dist/Wakeful-Windows-x64.zip` and prints its SHA-256. It embeds `wakeful.ico` in the executable.

## Ports and browser storage

Both launchers bind only to `127.0.0.1`. If the preferred port is occupied,
they bind the first available port among the next 20 ports, then fall back to
an available system-selected port. They open the browser only after binding
successfully and print the address they actually use.

Use `python serve.py --port 8775` or
`dotnet run --project WakefulServer.csproj -- --port 8775` to choose a preferred
port. Add `--no-browser` to either launcher to print its address without opening
a browser. Port `0` requests an available system-selected port directly.

Browser storage belongs to the exact address, including its port. Return to the
same address to recover a saved session. Each port has separate preferences.

## Sessions and customization

- **Customize** opens drafts for the message and timer duration. **Apply changes**
  saves both together. **Cancel**, Escape, or closing the panel discards both drafts.
  Durations must be whole minutes between 1 minute and 24 hours.
- Mode and duration controls are disabled while a session is running or awaiting
  recovery. The bedside message can still be edited.
- An ended timer returns to its configured duration. A completed timer shows
  **Completed** and **Start again**, with the screen lock off.
- Refreshing or reopening the same address recovers the last session. A running
  timer keeps its original deadline; a running stopwatch includes time away.
  A paused stopwatch keeps its paused elapsed time. Recovery waits for **Resume**
  before requesting a screen lock, and offers **Discard session** instead.
- A timer whose deadline passed while the page was closed is shown as completed.
  Closing the page releases its screen lock, even though timestamps can be recovered.
- The wake indicator remains visible on phones. If the browser releases or refuses
  a lock, the app reports that separately from session progress. Returning to a
  visible tab reacquires an active session's lock; **Retry screen lock** allows a
  manual attempt after a failure. No retry loop runs.
- If browser storage is blocked or full, the app still runs and explicitly reports
  that changes and recovery cannot be saved.

## Files

- `index.html` — page structure
- `styles.css` — visual design
- `app.js` — timer, stopwatch, customization, fullscreen, and wake-lock logic
- `favicon.svg` — local browser-tab icon
- `serve.py` — optional Python local server
- `launch.py` — Windows desktop launcher with existing-instance detection
- `desktop_session.py` — manages the desktop browser session and local server lifetime
- `wakeful.ico` — desktop shortcut and Windows executable icon
- `WakefulServer.cs` and `WakefulServer.csproj` — optional C# local server
- `assets/branding/approved-20261024/` — source artwork and icon exports used to create the favicon and Windows icon

Your message, mode, duration, and last session's timing are stored only in that
browser's local storage. Both servers expose only the four public app assets.

Wakeful prevents display sleep where the browser supports it. Microsoft Teams manages presence separately.

## Development checks

The JavaScript and Python regression checks use the standard Node.js and Python
test runners.

- `node --test tests/app.test.cjs` — wake-lock lifecycle, delayed requests,
  settings validation, timer completion, session recovery, and stopwatch timing.
- `python -B -m unittest discover -s tests -p "test_*.py" -v` — real Python HTTP
  responses, HEAD requests, public-file boundaries, and occupied-port fallback.
  After a C# build, this also tests the compiled launcher from another folder with
  an occupied port. The C# check skips if its build or .NET 8 runtime is unavailable.
- `dotnet build WakefulServer.csproj --configuration Release` — compile the
  optional C# launcher for its HTTP check.

Rebuild C# after changing public assets before running its HTTP check. The check
uses a Release build when present, otherwise Debug.

## License

Wakeful uses the MIT License. [License text](LICENSE)
