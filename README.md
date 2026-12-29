# Cue · Teleprompter PWA

A voice-aware teleprompter for iPadOS Safari. No native app, no Xcode, no developer account. Plain HTML/CSS/JS that you can host on any static host.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell: library, editor, prompter, phone remote, settings |
| `style.css` | All styling |
| `main.js` | App logic, organized in labeled sections |
| `pairing.js` | Pairing code and encryption for the phone remote |
| `vendor/` | The two outside libraries the phone remote uses, kept here |
| `tests/` | Checks, run with `node --test tests/*.test.js` |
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

- On the iPad: tap **Remote**, which shows a QR code and a 26-character code.
- On the phone: scan the QR (it opens the same site with `#remote=CODE`), or open the site with `?remote` at the end and type the code.
- The remote can play/pause, nudge speed, jump between scripts, and restart.

The remote relays tiny JSON messages through a public MQTT broker over WebSocket (broker.emqx.io), because a static host cannot run its own WebSocket server. Both devices therefore need internet while the remote is in use; everything else in the app is fully offline. Messages contain only commands and the script title, never the script text. They are encrypted with a key made from the code, and the relay is told not to keep them. The relay receives the IP address of both devices; the pairing window and the phone page say so, so change that text in `index.html` too if you change the relay. If you prefer your own relay, change the `BROKER` constant in `main.js` to any MQTT-over-WSS endpoint, and the address in the Content-Security-Policy of `index.html`.

## Bluetooth page-turner pedals

They act as keyboards. Mappings while the prompter is open:

- Space / Enter / PageDown: play-pause
- PageUp: restart
- Arrow up / down: speed ±5 wpm
- Arrow left / right: previous / next script

## Tap zones

While prompting, the left third of the screen slows down, the right third speeds up, and the center toggles play/pause. Designed for arm's length.
