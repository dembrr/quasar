# Quasar ✦
**English** · [Русский](README.ru.md)

Space-themed clipboard history for the macOS menu bar. It's an alternative to PasteNow and the little brother of [Pulsar](https://github.com/dembrr/pulsar).

Press **⌘⇧V** and a fleet of glass ships appears beneath the menu bar icon. Each ship holds something you copied. The ships float in zero gravity while comets streak across the dark sky behind them. The last thing you copied is already selected. Use the arrow keys to pick what you want, then press **⌘V** to paste it where you were working.

## Install

1. Download `Quasar-…-macOS.zip` from [Releases](https://github.com/dembrr/quasar/releases) and unzip it.
2. Drag **Quasar.app** into the Applications folder.
3. Open the app. macOS will say it can't verify the developer because Apple hasn't notarized the app. Open **System Settings → Privacy & Security**, find Quasar near the bottom, and click **"Open Anyway"**. You only need to do this once.
4. To make ⌘V paste automatically, grant Quasar **Accessibility** permission. The first time you open the window, you'll see a banner with an "Allow" button. Without permission, Quasar copies the entry to the clipboard and you press ⌘V again to paste it.

Works on macOS 11 and later, on Apple Silicon and Intel. Liquid Glass requires macOS 26.

## Features

- Keeps up to 200 entries of **text**, **links**, **code**, **images** (with thumbnails), and **files** from Finder
- Each ship has a label on its hull (`TEXT`, `LINK`, `CODE`, `IMAGE`, `FILE`, `SECRET`) and a quick-paste badge from `⌘1` to `⌘0`. It also shows when you copied the entry and which app it came from
- To search, open the window and start typing
- **Secret protection.** Passwords, API keys (OpenAI, Anthropic, GitHub, AWS, Google, Slack), JWTs, private keys, and card numbers are hidden behind `••••`. Hold ⌥ to peek. They're never written to disk and disappear when you restart the app. Anything copied from a password manager (Passwords, Keychain Access, 1Password, Bitwarden…) is also treated as a secret.
- **Settings** (the gear in the search bar or "Settings…" in the menu bar icon's menu):
  - Choose how many ships you can see at once, from 3 to 10
  - Set any keyboard shortcut. Click "Change" and press the key combination
  - **Liquid Glass** puts real macOS 26 system glass under the ships (`NSGlassEffectView`)
  - **Floating panels** let the ships sway in zero gravity or stay still
  - **Dark theme** shows only the entries on gray panels in system colors, without the sky or decorations
  - Secret protection
  - **Launch at login** adds Quasar to macOS Login Items (macOS 13+).

| Keys | Action |
| --- | --- |
| ⌘⇧V | Open or close (you can change this in Settings) |
| ↑ ↓ / trackpad | Select an entry or scroll the list (you can drag the scrollbar on the right) |
| ⌘V or ↩ | Paste into the previous app |
| ⌘1…⌘9, ⌘0 | Paste the ship with that badge right away |
| ⌘C | Copy only |
| ⌫ or ⌘⌫ | Delete the entry (⌫ is enough when the search field is empty) |
| ⌘A, then ⌫ | Select all matching entries and delete them |
| ⌥ (hold) | Show the selected secret |
| esc | Clear the search or close |

## Stack

[Tauri 2](https://tauri.app) · Rust (NSPasteboard and NSGlassEffectView via [objc2](https://crates.io/crates/objc2), ⌘V via CGEvent) · plain HTML/CSS/JS without bundlers or npm · Canvas 2D

## Build from source

You need macOS and [Rust](https://rustup.rs).

```sh
cd src-tauri
cargo run                   # QUASAR_SHOW=1 cargo run — open the window right away
cargo test                  # secret detection tests
```

Build `Quasar.app` and install it in `/Applications`.

```sh
tools/bundle.sh                 # --universal — for Apple Silicon and Intel
```

If your keychain has an Apple Development certificate, the script uses it to sign the app. That keeps the Accessibility permission in place after a rebuild. The `tools/make_icons.py` script draws the icons and requires Pillow.
