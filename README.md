# Cue · Teleprompter PWA

A voice-aware teleprompter for iPadOS Safari. No native app, no Xcode, no developer account. Plain HTML/CSS/JS that you can host on any static host.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell: library, editor, prompter, phone remote, settings |
| `style.css` | All styling |
| `main.js` | App logic, organized in labeled sections |
| `manifest.json` | PWA manifest |
| `sw.js` | Service worker (offline support) |
| `icons/` | Home Screen icons |

## Hosting and install

1. Upload the whole folder to any static host. GitHub Pages works: create a repo, push these files, enable Pages, done. HTTPS is required (Pages provides it).
2. Open the URL in Safari on the iPad.
3. Tap Share → **Add to Home Screen**. The app now launches full screen with its own icon and works offline after the first load.

Important: the microphone (voice pause) and the service worker (offline) only work over HTTPS. Opening `index.html` directly from the Files app via `file://` will show the app, but those two features will be unavailable, so hosting it is strongly recommended.

## Multi-script .txt format

One file can hold your whole library. Either convention works:

```
### Morning show intro
Welcome back, everyone...

### Product demo
Today I want to show you...
```

or

```
First script text...
---
Second script text...
```

With `---`, the first line of each chunk becomes the title. This is also documented inside the app's Import dialog.

## Voice pause (how it works)

iPadOS Safari has no SpeechRecognition API, so this is deliberately not word tracking. The app listens to your mic level (Web Audio AnalyserNode) and treats you as "speaking" or "silent." Speaking scrolls at your set WPM; silence eases the scroll to a stop; talking again eases it back in. Tune the sensitivity slider in Settings while watching the live level meter.

## Phone remote

- On the iPad: tap **Remote**, which shows a QR code and a 6-character code.
- On the phone: scan the QR (it opens the same site with `?remote=CODE`), or open the site manually and type the code.
- The remote can play/pause, nudge speed, scroll the text up and down manually, toggle voice pause, jump between scripts, and restart.
- Voice pause note: iPadOS only shows the microphone permission prompt after a local tap, so grant mic access once by tapping the Voice button on the iPad itself; after that the remote can toggle it freely.

The remote relays tiny JSON messages through a public MQTT broker over WebSocket (broker.emqx.io), because a static host cannot run its own WebSocket server. Both devices therefore need internet while the remote is in use; everything else in the app is fully offline. Messages contain only commands and the script title, never the script text. If you prefer your own relay, change the `BROKER` constant in `main.js` to any MQTT-over-WSS endpoint.

## Manage the library from a computer

Open the site on the computer (or scan the same QR) and enter the pairing code: the controller page has two tabs, **Remote** and **Library**. The Library tab is a live mirror of the iPad's script library. You can create, edit, rename, re-speed, reorder, delete, and even load a script into the prompter, all while the iPad keeps prompting and the phone keeps its remote. The iPad holds the master copy; script text is AES-GCM encrypted with a key derived from the pairing code before it crosses the public relay, so the relay only ever sees ciphertext. If the loaded script is edited mid-read, the iPad refreshes it in place without losing the scroll position.

The Remote tab works on the computer too, with keyboard shortcuts: space play-pause, arrows for speed and script switching, R to restart.

## Speed reader (RSVP)

A separate function from the teleprompter, opened with the **Reader** button. It shows one word at a time, spreeder-style, with the pivot letter fixed under two amber guides. Delays stretch automatically for commas, sentence ends, paragraph breaks, and long words.

- **Import PDF**: text is extracted client-side (pdf.js, loaded once from a CDN and then cached offline). Scanned image-only PDFs are detected and rejected with a clear message, since there is no OCR.
- **Import .txt** or copy a script over from the teleprompter library.
- **Pause words**: a comma-separated list of words or multi-word phrases (e.g. `figure, table 3, see chart`). When one completes on screen, the reader hard-stops and opens a context panel showing the surrounding original text, with the PDF page number, so you can check the actual figure before tapping play to continue.
- Controls: play/pause (tap the word box or space), ±25 wpm, back/forward 10 words, restart, and a scrub bar. Pausing at any point also shows the context panel. Reader speed is independent from teleprompter speeds (100 to 900 wpm).

## Per-script reading speed

Every script carries its own WPM. The import dialog asks which speed to assign to the whole batch, the +/- controls in the prompter adjust the loaded script's speed and remember it, and the library shows each script's speed in its estimate. Scripts without their own speed fall back to the default (140 wpm).

## Bulk actions

Tap **Select** in the library to enter selection mode: tick individual scripts or use **Select all**, then **Delete** (with confirmation, including delete-all) or **Set speed** to assign one WPM to every selected script at once.

## Manual scrolling on the iPad

Drag the text up or down with one finger anywhere on the prompter screen. Auto-scroll holds while your finger is down and resumes when you let go. Short taps still hit the tap zones.

## Bluetooth page-turner pedals

They act as keyboards. Mappings while the prompter is open:

- Space / Enter / PageDown: play-pause
- PageUp: restart
- Arrow up / down: speed ±5 wpm
- Arrow left / right: previous / next script

## Tap zones

While prompting, the left third of the screen slows down, the right third speeds up, and the center toggles play/pause. Designed for arm's length.
