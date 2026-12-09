#!/bin/bash
# Builds build/VJSaver.app (universal) and build/VJSaver.saver. Needs Xcode command line tools.
set -euo pipefail
cd "$(dirname "$0")"
OUT=build
APP=$OUT/VJSaver.app
SAVER=$OUT/VJSaver.saver
rm -rf "$APP" "$SAVER"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$SAVER/Contents/MacOS"

echo "• app"
for arch in arm64 x86_64; do
  swiftc -O -target $arch-apple-macos12.0 -o "$OUT/VJSaver-$arch" native/VJSaver/main.swift \
    -framework Cocoa -framework WebKit -framework Network -framework IOKit
done
lipo -create "$OUT/VJSaver-arm64" "$OUT/VJSaver-x86_64" -output "$APP/Contents/MacOS/VJSaver"
rm "$OUT/VJSaver-arm64" "$OUT/VJSaver-x86_64"
cp native/VJSaver/Info.plist "$APP/Contents/Info.plist"
rsync -a --delete --exclude '.DS_Store' web/ "$APP/Contents/Resources/web/"

echo "• screen saver"
cp native/Saver/Info.plist "$SAVER/Contents/Info.plist"
clang -bundle -fobjc-arc -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
  -framework ScreenSaver -framework Cocoa -o "$SAVER/Contents/MacOS/VJSaver" native/Saver/VJSaverView.m

echo "• sign (ad hoc)"
codesign --force --deep --sign - "$APP"
codesign --force --sign - "$SAVER"
echo "done → $APP, $SAVER"
