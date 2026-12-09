// VJ Saver — fullscreen kiosk host for the WebGL/MediaPipe VJ engine.
//
// Runs as a menu-bar agent. After N idle minutes (or when the VJSaver.saver screen saver
// fires vjsaver://show, or from the menu) it covers every screen. ESC is the only way out:
// no menu bar, no Dock, no ⌘Tab, no ⌘Q, no ⌘H, cursor hidden, mouse movement ignored.
//
//   VJSaver.app                 agent mode (menu bar icon, idle timer)
//   VJSaver.app --show          start the show immediately, quit on ESC
//   open vjsaver://show         start the show in the running agent

import Cocoa
import WebKit
import Network
import IOKit.pwr_mgt
import AVFoundation

// MARK: - tiny static file server on 127.0.0.1 (localhost is a secure context -> getUserMedia works)

final class StaticServer {
    let root: URL
    private var listener: NWListener?
    private(set) var port: UInt16 = 0

    init(root: URL) { self.root = root.standardizedFileURL }

    func start(_ ready: @escaping (UInt16) -> Void) throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
        params.allowLocalEndpointReuse = true
        let l = try NWListener(using: params)
        l.stateUpdateHandler = { [weak self, weak l] st in
            if case .ready = st, let p = l?.port?.rawValue { self?.port = p; ready(p) }
        }
        l.newConnectionHandler = { [weak self] c in self?.serve(c) }
        l.start(queue: .global(qos: .userInitiated))
        listener = l
    }

    private func serve(_ c: NWConnection) {
        c.start(queue: .global(qos: .userInitiated))
        read(c, Data())
    }

    private func read(_ c: NWConnection, _ buf: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, err in
            guard let self else { c.cancel(); return }
            var b = buf
            if let data { b.append(data) }
            if let r = b.range(of: Data("\r\n\r\n".utf8)) {
                self.respond(c, head: String(decoding: b[..<r.lowerBound], as: UTF8.self))
            } else if done || err != nil || b.count > 1 << 16 {
                c.cancel()
            } else {
                self.read(c, b)
            }
        }
    }

    private static let types: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8",
        "css": "text/css", "json": "application/json", "wasm": "application/wasm", "png": "image/png",
        "jpg": "image/jpeg", "svg": "image/svg+xml", "task": "application/octet-stream", "tflite": "application/octet-stream",
    ]

    private func respond(_ c: NWConnection, head: String) {
        let first = head.split(separator: "\r\n").first ?? ""
        let parts = first.split(separator: " ")
        var status = "200 OK"
        var body = Data()
        var type = "text/plain"
        if parts.count >= 2, parts[0] == "GET" || parts[0] == "HEAD" {
            var path = String(parts[1].split(separator: "?").first ?? "/")
            path = path.removingPercentEncoding ?? path
            if path.hasSuffix("/") { path += "index.html" }
            let file = root.appendingPathComponent(String(path.drop(while: { $0 == "/" }))).standardizedFileURL
            if file.path.hasPrefix(root.path + "/"), let d = try? Data(contentsOf: file) {
                body = d
                type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
            } else {
                status = "404 Not Found"
            }
            if parts[0] == "HEAD" { body = Data() }
        } else {
            status = "405 Method Not Allowed"
        }
        var h = "HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\n"
        h += "Cache-Control: no-cache\r\nCross-Origin-Opener-Policy: same-origin\r\nConnection: close\r\n\r\n"
        var out = Data(h.utf8)
        out.append(body)
        c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
    }
}

// MARK: - windows

final class KioskWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    // swallow every key equivalent (⌘Q, ⌘W, ⌘H, ⌘M …) — the page decides what keys do
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.keyCode == 53 { (NSApp.delegate as? AppDelegate)?.hideShow(); return true }
        contentView?.subviews.first?.keyDown(with: event)
        return true
    }
    override func cancelOperation(_ sender: Any?) {}
}

final class VJWebView: WKWebView {
    override var acceptsFirstResponder: Bool { true }
}

// MARK: - app

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    let server: StaticServer
    var windows: [NSWindow] = []
    var web: VJWebView?
    var statusItem: NSStatusItem?
    var idleTimer: Timer?
    var showing = false
    var pendingShow = false
    let showOnly: Bool
    var assertion: IOPMAssertionID = 0
    var escMonitor: Any?

    var idleMinutes: Double {
        get { let v = UserDefaults.standard.double(forKey: "idleMinutes"); return v == 0 ? 5 : v }
        set { UserDefaults.standard.set(newValue, forKey: "idleMinutes") }
    }

    init(showOnly: Bool) {
        self.showOnly = showOnly
        let res = Bundle.main.resourceURL!.appendingPathComponent("web")
        let dev = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("../../../web")
        server = StaticServer(root: FileManager.default.fileExists(atPath: res.path) ? res : dev)
        super.init()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        do {
            try server.start { [weak self] _ in
                DispatchQueue.main.async { if self?.pendingShow == true { self?.pendingShow = false; self?.startShow() } }
            }
        } catch {
            NSLog("VJSaver: server failed: \(error)")
        }
        if !showOnly { askPermissions {} }
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(handleURL(_:reply:)),
                                                     forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
        if showOnly {
            NSApp.setActivationPolicy(.regular)
            requestShow()
        } else {
            NSApp.setActivationPolicy(.accessory)
            buildMenu()
            idleTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.checkIdle() }
        }
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.screensDidSleepNotification, object: nil, queue: .main) { [weak self] _ in self?.hideShow() }
        ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in self?.hideShow() }
        DistributedNotificationCenter.default().addObserver(forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main) { [weak self] _ in
            // the lock screen sits above us anyway; free the camera
            self?.hideShow()
        }
    }

    @objc func handleURL(_ e: NSAppleEventDescriptor, reply: NSAppleEventDescriptor) {
        guard let s = e.paramDescriptor(forKeyword: keyDirectObject)?.stringValue, let u = URL(string: s) else { return }
        if u.host == "show" || u.path == "/show" { requestShow() }
        if u.host == "hide" { hideShow() }
    }

    // MARK: menu bar

    func buildMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let b = item.button {
            b.image = NSImage(systemSymbolName: "sparkles.tv", accessibilityDescription: "VJ Saver")
            if b.image == nil { b.title = "VJ" }
        }
        let m = NSMenu()
        m.addItem(withTitle: "Start VJ Saver now", action: #selector(startNow), keyEquivalent: "").target = self
        m.addItem(.separator())
        let head = NSMenuItem(title: "Start when idle for", action: nil, keyEquivalent: "")
        head.isEnabled = false
        m.addItem(head)
        for mins in [1.0, 3, 5, 10, 15, 30, 60, -1] {
            let it = NSMenuItem(title: mins < 0 ? "  never (manual / screen saver only)" : "  \(Int(mins)) min", action: #selector(setIdle(_:)), keyEquivalent: "")
            it.target = self
            it.tag = Int(mins)
            it.state = (mins == idleMinutes) ? .on : .off
            m.addItem(it)
        }
        m.addItem(.separator())
        let dw = NSMenuItem(title: "Don't start while video/calls keep the display awake", action: #selector(toggleRespect(_:)), keyEquivalent: "")
        dw.target = self
        dw.state = respectAssertions ? .on : .off
        m.addItem(dw)
        m.addItem(.separator())
        m.addItem(withTitle: "Quit VJ Saver", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        item.menu = m
        statusItem = item
    }

    var respectAssertions: Bool {
        get { UserDefaults.standard.object(forKey: "respectAssertions") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "respectAssertions") }
    }

    @objc func toggleRespect(_ s: NSMenuItem) { respectAssertions.toggle(); s.state = respectAssertions ? .on : .off }

    @objc func setIdle(_ s: NSMenuItem) {
        idleMinutes = Double(s.tag)
        s.menu?.items.forEach { if $0.action == #selector(setIdle(_:)) { $0.state = $0 == s ? .on : .off } }
    }

    @objc func startNow() {
        // give the menu time to close so the click does not count as activity
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.requestShow() }
    }

    // MARK: idle detection

    func secondsIdle() -> Double {
        let any = CGEventType(rawValue: ~0)!
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
    }

    func displayHeldAwake() -> Bool {
        var dict: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsStatus(&dict) == kIOReturnSuccess, let d = dict?.takeRetainedValue() as? [String: Int] else { return false }
        return (d["PreventUserIdleDisplaySleep"] ?? 0) > 0
    }

    func checkIdle() {
        guard !showing, idleMinutes > 0 else { return }
        if secondsIdle() >= idleMinutes * 60 {
            if respectAssertions && displayHeldAwake() { return }
            requestShow()
        }
    }

    // MARK: show

    func requestShow() {
        if server.port == 0 { pendingShow = true; return }
        // ask for camera + mic before the kiosk window goes up: a system prompt shown later
        // would sit underneath the screen-saver-level window where it can't be answered
        askPermissions { [weak self] in self?.startShow() }
    }

    func askPermissions(_ done: @escaping () -> Void) {
        let pending = [AVMediaType.video, .audio].filter { AVCaptureDevice.authorizationStatus(for: $0) == .notDetermined }
        guard let first = pending.first else { done(); return }
        NSApp.activate(ignoringOtherApps: true)
        AVCaptureDevice.requestAccess(for: first) { _ in
            DispatchQueue.main.async { self.askPermissions(done) }
        }
    }

    func startShow() {
        guard !showing else { return }
        showing = true

        let cfg = WKWebViewConfiguration()
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.userContentController.add(self, name: "vj")
        let main = NSScreen.main ?? NSScreen.screens[0]

        for screen in NSScreen.screens {
            let w = KioskWindow(contentRect: screen.frame, styleMask: [.borderless], backing: .buffered, defer: false, screen: screen)
            w.level = .screenSaver
            w.backgroundColor = .black
            w.isOpaque = true
            w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            w.isReleasedWhenClosed = false
            w.acceptsMouseMovedEvents = true
            w.setFrame(screen.frame, display: true)
            if screen == main {
                let v = VJWebView(frame: NSRect(origin: .zero, size: screen.frame.size), configuration: cfg)
                v.autoresizingMask = [.width, .height]
                v.uiDelegate = self
                v.navigationDelegate = self
                v.setValue(false, forKey: "drawsBackground")
                w.contentView = NSView(frame: v.frame)
                w.contentView?.wantsLayer = true
                w.contentView?.layer?.backgroundColor = NSColor.black.cgColor
                w.contentView?.addSubview(v)
                v.load(URLRequest(url: URL(string: "http://127.0.0.1:\(server.port)/index.html")!))
                web = v
            }
            windows.append(w)
        }

        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        NSApp.presentationOptions = [.hideDock, .hideMenuBar, .disableProcessSwitching, .disableHideApplication, .disableAppleMenu, .disableSessionTermination]
        for w in windows { w.orderFrontRegardless() }
        if let v = web, let w = v.window { w.makeKeyAndOrderFront(nil); w.makeFirstResponder(v) }
        // the page hides the cursor (CSS) and shows it while the mouse moves, for placing lenses

        // keep the screen on while the show runs; the system's display sleep then applies after ESC
        IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
                                    IOPMAssertionLevel(kIOPMAssertionLevelOn), "VJ Saver show" as CFString, &assertion)

        // safety net: ESC always ends the show even if the page hangs
        escMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            if e.keyCode == 53 { self?.hideShow(); return nil }
            return e
        }
    }

    func hideShow() {
        guard showing else { return }
        showing = false
        if let m = escMonitor { NSEvent.removeMonitor(m); escMonitor = nil }
        if assertion != 0 { IOPMAssertionRelease(assertion); assertion = 0 }
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "vj")
        web?.loadHTMLString("", baseURL: nil)   // stops camera + mic
        web?.removeFromSuperview()
        web = nil
        for w in windows { w.orderOut(nil); w.close() }
        windows.removeAll()
        NSApp.presentationOptions = []
        if showOnly { NSApp.terminate(nil) }
        else { NSApp.setActivationPolicy(.accessory); NSApp.hide(nil) }
    }

    // MARK: WebKit

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if (m.body as? String) == "exit" { DispatchQueue.main.async { self.hideShow() } }
    }

    @available(macOS 12.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host == "127.0.0.1" ? .grant : .deny)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        // ⌘Q / logout while the show runs: only ESC ends it (logout/restart is still honoured)
        if showing, NSApp.currentEvent?.type == .keyDown { return .terminateCancel }
        return .terminateNow
    }
}

let showOnly = CommandLine.arguments.contains("--show")
let app = NSApplication.shared
let delegate = AppDelegate(showOnly: showOnly)
app.delegate = delegate
app.run()
