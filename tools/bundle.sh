#!/bin/zsh
# Сборка Quasar.app и установка в /Applications (+ автозапуск при входе).
#   tools/bundle.sh            — собрать и установить
#   tools/bundle.sh --no-login — без автозапуска
#   tools/bundle.sh --universal — универсальная сборка (Apple Silicon + Intel) для выпуска
set -euo pipefail

ROOT=${0:A:h:h}
APP_ID=app.quasar.clipboard
VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/src-tauri/tauri.conf.json" | head -1)
DEST=/Applications/Quasar.app
AGENT=~/Library/LaunchAgents/$APP_ID.plist

echo "→ release-сборка"
if [[ " $* " == *" --universal "* ]]; then
  # для выпуска: один файл и для Apple Silicon, и для Intel
  echo "  (универсальная: Apple Silicon + Intel)"
  (cd "$ROOT/src-tauri" && cargo build --release --target aarch64-apple-darwin && cargo build --release --target x86_64-apple-darwin)
  mkdir -p "$ROOT/src-tauri/target/release"
  lipo -create -output "$ROOT/src-tauri/target/release/quasar" \
    "$ROOT/src-tauri/target/aarch64-apple-darwin/release/quasar" \
    "$ROOT/src-tauri/target/x86_64-apple-darwin/release/quasar"
else
  (cd "$ROOT/src-tauri" && cargo build --release)
fi

echo "→ упаковка Quasar.app"
BUILD="$ROOT/src-tauri/target/release/bundle-manual/Quasar.app"
rm -rf "$BUILD"
mkdir -p "$BUILD/Contents/MacOS" "$BUILD/Contents/Resources"
cp "$ROOT/src-tauri/target/release/quasar" "$BUILD/Contents/MacOS/quasar"
cp "$ROOT/src-tauri/icons/icon.icns" "$BUILD/Contents/Resources/icon.icns"
cat > "$BUILD/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Quasar</string>
  <key>CFBundleDisplayName</key><string>Quasar</string>
  <key>CFBundleIdentifier</key><string>$APP_ID</string>
  <key>CFBundleExecutable</key><string>quasar</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <!-- только строка меню: без иконки в Dock даже на старте -->
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# Подписываем сертификатом Apple Development, если он есть: подпись тогда одинаковая
# от сборки к сборке и macOS не сбрасывает разрешение «Универсальный доступ».
# Без сертификата — локальная подпись (после каждой сборки доступ придётся выдать заново).
IDENTITY=$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')
if [[ -n $IDENTITY ]]; then
  echo "→ подпись сертификатом разработчика"
  codesign --force --deep --options runtime --sign "$IDENTITY" "$BUILD"
else
  echo "→ локальная подпись"
  codesign --force --deep --sign - "$BUILD"
fi

echo "→ установка в $DEST"
pkill -x quasar 2>/dev/null || true
rm -rf "$DEST"
cp -R "$BUILD" "$DEST"

if [[ " $* " != *" --no-login "* ]]; then
  echo "→ автозапуск при входе ($AGENT)"
  mkdir -p ~/Library/LaunchAgents
  cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$APP_ID</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/open</string><string>-g</string><string>-a</string><string>$DEST</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
PLIST
  launchctl bootout gui/$(id -u)/$APP_ID 2>/dev/null || true
  launchctl bootstrap gui/$(id -u) "$AGENT"
fi

echo "→ запуск"
open "$DEST"
echo "готово: $DEST"
