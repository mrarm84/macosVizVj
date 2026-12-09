#!/bin/bash
# Installs VJ Saver for the current user:
#   ~/Applications/VJSaver.app             the show (menu bar agent, starts after idle)
#   ~/Library/Screen Savers/VJSaver.saver  pick "VJ Saver" in System Settings → Screen Saver
#   ~/Library/LaunchAgents/local.vjsaver.plist  starts the agent at login
# Uninstall: ./install.sh --uninstall
set -euo pipefail
cd "$(dirname "$0")"
AGENT=~/Library/LaunchAgents/local.vjsaver.plist

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)" "$AGENT" 2>/dev/null || true
  pkill -x VJSaver 2>/dev/null || true
  rm -rf ~/Applications/VJSaver.app ~/Library/Screen\ Savers/VJSaver.saver "$AGENT"
  echo "removed"; exit 0
fi

[[ -d build/VJSaver.app ]] || ./build.sh
mkdir -p ~/Applications ~/Library/Screen\ Savers ~/Library/LaunchAgents
pkill -x VJSaver 2>/dev/null || true
rm -rf ~/Applications/VJSaver.app ~/Library/Screen\ Savers/VJSaver.saver
cp -R build/VJSaver.app ~/Applications/
cp -R build/VJSaver.saver ~/Library/Screen\ Savers/
# macOS keeps the previous .saver loaded until its host exits
killall legacyScreenSaver "legacyScreenSaver (Wallpaper)" 2>/dev/null || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f ~/Applications/VJSaver.app

cat > "$AGENT" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.vjsaver</string>
  <key>ProgramArguments</key><array><string>$HOME/Applications/VJSaver.app/Contents/MacOS/VJSaver</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)" "$AGENT" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENT"
echo "installed. Menu bar ✨ icon → 'Start VJ Saver now' (first run asks for camera + mic)."
