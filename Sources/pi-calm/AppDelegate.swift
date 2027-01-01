import AppKit
import WebKit
import PicalmCore

// pi-calm — a native macOS shell around `pi --mode rpc`.
// The whole UI is one WKWebView (index.html); Swift is only the glue:
// spawn pi, pipe JSONL both ways, answer window.titlebar.

final class AppDelegate: NSObject, NSApplicationDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 980, height: 720),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
    let pi = PiProcess()
    var updateJob: Process?
    var theme: Theme = .load()
    let handlers = HandlerController()
    var webView: WKWebView!

    func applicationDidFinishLaunching(_ note: Notification) {
        // Without a main menu, key equivalents (⌘C/⌘V/⌘X/⌘A, even ⌘Q) are
        // never dispatched, so copy & paste in the web view did nothing.
        // Minimal app + Edit menu wires them into the responder chain.
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About pi-calm",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit pi-calm",
            action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")),
                     keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")),
                     keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)),
                     keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)),
                     keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)),
                     keyEquivalent: "v")
        edit.addItem(withTitle: "Select All",
                     action: #selector(NSText.selectAll(_:)),
                     keyEquivalent: "a")
        editItem.submenu = edit
        NSApp.mainMenu = mainMenu

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        // PICALM_GW=1 (or a base URL) routes Sign in through the gw broker's
        // device flow instead of the local gws consent dance.
        let gwBase = ProcessInfo.processInfo.environment["PICALM_GW"] ?? ""
        let ver = Bundle.main.object(
          forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        config.userContentController.addUserScript(WKUserScript(
            source: """
            window.PICALM_GW = "\(gwBase)";
            window.PICALM_VERSION = "\(ver)";
            window.picalmSend = function (obj) {
                window.webkit.messageHandlers.toPi.postMessage(obj);
            };
            window.addEventListener("error", function (e) {
                var d = e.error || {};
                window.picalmSend({ type: "js_error",
                    message: String(d.stack || d.message || e.message),
                    source: String(e.filename), line: e.lineno });
            });
            """,
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        handlers.delegate = self
        config.userContentController.add(handlers, name: "toPi")
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.contentView = webView
        if let url = Bundle.main.url(forResource: "index", withExtension: "html",
                                     subdirectory: "Web") {
            // Everything the webview reads stays under the user's home: the
            // shell UI is mirrored there at launch (the bundle can sit in
            // /Applications, outside home) and the read scope is home, so
            // opened documents keep their relative assets.
            let fm = FileManager.default
            let homeWeb = fm.homeDirectoryForCurrentUser.appendingPathComponent(
                "Library/Application Support/pi-calm/Web")
            try? fm.removeItem(at: homeWeb)
            try? fm.createDirectory(at: homeWeb.deletingLastPathComponent(),
                                    withIntermediateDirectories: true)
            try? fm.copyItem(at: url.deletingLastPathComponent(), to: homeWeb)
            webView.loadFileURL(homeWeb.appendingPathComponent("index.html"),
                                allowingReadAccessTo:
                                  fm.homeDirectoryForCurrentUser)
        }
        window.title = "pi-calm"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.center()
        window.makeKeyAndOrderFront(nil)
        if ProcessInfo.processInfo.environment["PICALM_FULLSCREEN"] == "1" {
            window.toggleFullScreen(nil)
        }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)

        pi.onLine = { [weak self] line in
            DispatchQueue.main.async { self?.postToWeb("pi", line) }
        }
        // A machine that never ran `gws auth setup` gets the bundled OAuth
        // client, so sign-in needs no gcloud.
        pi.seedGwsClientSecret()
        pi.start()

        applyTheme()
        window.makeFirstResponder(webView)

        // Autotest hook (see README): PICALM_AUTORUN submits a query once the
        // page is up; PICALM_SHOT writes a webview PNG after it settles.
        // Screenshots go outside the repo (e.g. /tmp/picalm-shots).
        let autorun = ProcessInfo.processInfo.environment["PICALM_AUTORUN"]
        let evalJs = ProcessInfo.processInfo.environment["PICALM_EVAL"]
        let openUI = ProcessInfo.processInfo.environment["PICALM_OPEN"]
        let shotEnv = ProcessInfo.processInfo.environment["PICALM_SHOT"]
        if autorun != nil || evalJs != nil || openUI != nil || shotEnv != nil {
            let shot = ProcessInfo.processInfo.environment["PICALM_SHOT"]
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
                self?.autorunAndShoot(autorun, evalJs, shot)
            }
        }
        // Repro hook: PICALM_RESTART=n relaunches pi n times (folder-picker path).
        let restarts = Int(ProcessInfo.processInfo.environment["PICALM_RESTART"] ?? "0") ?? 0
        if restarts > 0 {
            for i in 1...restarts {
                DispatchQueue.main.asyncAfter(deadline: .now() + Double(4 * i)) { [weak self] in
                    guard let self else { return }
                    self.pi.restart(in: self.pi.cwdURL)
                }
            }
        }

        if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
                let js = "JSON.stringify({"
                    + "sel: !!document.getElementById('model-select'),"
                    + "note: !!document.getElementById('model-note'),"
                    + "label: !!document.getElementById('model-label'),"
                    + "opts: (document.getElementById('model-select')||{options:[]}).options.length,"
                    + "core: typeof groupModelsByProvider,"
                    + "picalm: typeof window.picalm,"
                    + "coreFile: typeof markdown})"
                self.webView.evaluateJavaScript(js) { result, error in
                    debugLog("diag: \(result.map { String(describing: $0) } ?? "nil")"
                        + " err: \(error?.localizedDescription ?? "none")")
                    // Probe: does picalmSend work from inside evaluateJavaScript?
                    self.webView.evaluateJavaScript(
                        "window.picalmSend({type:'dbg2', msg:'from eval'})") { _, e2 in
                        debugLog("dbg2 eval err: \(e2?.localizedDescription ?? "none")")
                    }
                    // Probe: open the chats panel and report what rendered.
                    self.webView.evaluateJavaScript(
                        "openSessions(); 'opened'") { _, e3 in
                        debugLog("openSessions err: \(e3?.localizedDescription ?? "none")")
                        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
                            self.webView.evaluateJavaScript(
                                "var b = document.getElementById('session-list');"
                                + " JSON.stringify({children: b.children.length,"
                                + " html: b.innerHTML.slice(0, 120)})"
                            ) { r4, e4 in
                                debugLog("sessions: \(r4.map { String(describing: $0) } ?? "nil")"
                                    + " err: \(e4?.localizedDescription ?? "none")")
                            }
                        }
                    }
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    // Autotest: optionally submit a query, optionally run arbitrary JS
    // (PICALM_EVAL), wait for settle, then snapshot the webview.
    private func autorunAndShoot(_ query: String?, _ evalJs: String?, _ shotPath: String?) {
        guard let webView else { return }
        func beginSettling() {
            let deadline = Date().addingTimeInterval(90)
            func check() {
                webView.evaluateJavaScript("String(busy)") { result, _ in
                    let settled = (result as? String) == "false"
                    if settled || Date() > deadline {
                        func doShoot() {
                            guard let shotPath else { return }
                            let shoot = {
                                webView.takeSnapshot(with: nil) { image, error in
                                    guard let image,
                                          let tiff = image.tiffRepresentation,
                                          let rep = NSBitmapImageRep(data: tiff),
                                          let png = rep.representation(using: .png,
                                                                       properties: [:])
                                    else {
                                        debugLog("shot failed: \(error?.localizedDescription ?? "no image")")
                                        return
                                    }
                                    let url = URL(fileURLWithPath: shotPath)
                                    try? png.write(to: url)
                                    debugLog("shot: \(shotPath) (\(png.count) bytes)")
                                }
                            }
                            // PICALM_OPEN=sessions leaves the chats panel up for
                            // the screenshot; wait for the list to actually fill.
                            if ProcessInfo.processInfo.environment["PICALM_OPEN"] == "sessions" {
                                webView.evaluateJavaScript("openSessions()") { _, _ in
                                    func waitForList(_ tries: Int) {
                                        webView.evaluateJavaScript(
                                            "String(document.querySelectorAll"
                                            + "('#session-list .session-item,"
                                            + " #session-list .session-folder').length)"
                                        ) { r, _ in
                                            let n = Int((r as? String) ?? "0") ?? 0
                                            if n > 0 {
                                                // Pick the first chat so the shot
                                                // shows the expanded detail card.
                                                webView.evaluateJavaScript(
                                                    "var i = document.querySelector('.session-item');"
                                                    + " if (i) i.click();") { _, _ in
                                                    DispatchQueue.main.asyncAfter(
                                                        deadline: .now() + 3) { shoot() }
                                                }
                                            } else if tries <= 0 {
                                                shoot()
                                            } else {
                                                DispatchQueue.main.asyncAfter(
                                                    deadline: .now() + 1) { waitForList(tries - 1) }
                                            }
                                        }
                                    }
                                    waitForList(10)
                                }
                            } else {
                                shoot()
                            }
                        }
                        if let evalJs {
                            webView.evaluateJavaScript(evalJs) { _, err in
                                if let err { debugLog("eval err: \(err.localizedDescription)") }
                                DispatchQueue.main.asyncAfter(deadline: .now() + 8) { doShoot() }
                            }
                        } else {
                            doShoot()
                        }
                    } else {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { check() }
                    }
                }
            }
            check()
        }
        if let query {
            webView.evaluateJavaScript("input.value = \(jsString(query)); submit();") { _, _ in
                beginSettling()
            }
        } else {
            beginSettling()
        }
    }

    var webLoaded = false
    var pendingDocs: [URL] = []

    // `open -a pi-calm file.md` and Finder's Open With deliver an open
    // event, not argv; without this handler NSDocumentController shows a
    // bare "cannot open files in the Markdown / HTML format" alert.
    func application(_ application: NSApplication, open urls: [URL]) {
        for u in urls {
            guard ["md", "markdown", "html", "htm"].contains(
                u.pathExtension.lowercased()) else { continue }
            if webLoaded { postDoc(u) } else { pendingDocs.append(u) }
        }
    }

    func webView(_ webView: WKWebView, didFinish: WKNavigation!) {
        // The startup applyTheme ran against about:blank; set the theme
        // attribute now that the document exists.
        applyTheme()
        webLoaded = true
        for u in pendingDocs { postDoc(u) }
        pendingDocs = []
        // A file passed on the command line (or via Finder's Open With)
        // opens straight in the side panel.
        if let d = CommandLine.arguments.dropFirst().first,
           ["md", "markdown", "html", "htm"].contains(
             (d as NSString).pathExtension.lowercased()) {
            postDoc(URL(fileURLWithPath: (d as NSString).expandingTildeInPath))
        }
        seedViewerExtension()
        postToWeb("theme", theme.json)
        // Label the topbar folder; get_state doesn't carry cwd.
        postToWeb("folder", jsString(pi.cwdURL.path))
        postToWeb("fontsize", String(UserDefaults.standard.integer(forKey: "fontScale")))
        // Push the model list whenever it arrives (pi may answer after load).
        postToWeb("models", pi.modelsJSON)
        postToWeb("extensions", pi.extensionsInfoJSON())
        postToWeb("gws", pi.gwsInfoJSON())
        postToWeb("skills", pi.skillsInfoJSON())
        // Autotest hook: exercise the folder-change chain without the panel.
        if let f = ProcessInfo.processInfo.environment["PICALM_FOLDER"] {
            pi.restart(in: URL(fileURLWithPath: f), freshSession: false)
            postToWeb("folder", jsString(f))
        }
        // A previous self-update left its bundle aside; reclaim the name.
        try? FileManager.default.removeItem(
          atPath: Bundle.main.bundlePath + ".old")
        checkUpdate()
        // Version stamp for the Help modal.
        var ver = Bundle.main.object(
          forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        if let build = Bundle.main.object(
          forInfoDictionaryKey: "CFBundleVersion") as? String,
          !build.isEmpty, build != "1" {
          ver += " (" + build + ")"
        }
        postToWeb("version", "\"" + ver + "\"")
    }

    func setFontScale(_ pct: Int?) {
        let n = min(150, max(80, pct ?? 100))
        UserDefaults.standard.set(n, forKey: "fontScale")
        postToWeb("fontsize", String(n))
    }

    // JS -> Swift
    func postToWeb(_ type: String, _ payload: String) {
        let js = "window.picalm && window.picalm.\(type)(\(payload))"
        let debug = ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1"
        if debug { debugLog("push [\(type)]: \(payload.count) bytes") }
        webView.evaluateJavaScript(js) { _, error in
            if debug, let error {
                debugLog("js-error [\(type)]: \(error.localizedDescription)")
            }
        }
    }

    /// Restart pi in its current folder and push the folder (the panel then
    /// replays the session). Used after install and skill edits.
    func restartPi() {
        pi.restart(in: pi.cwdURL)
        postToWeb("folder", jsString(pi.cwdURL.path))
        postToWeb("skills", pi.skillsInfoJSON())
    }

    // ---- shell commands outside pi ---------------------------------------

    /// Run a shell command and post the result back as a pi-style `response`
    /// record. First-launch setup has to work *before* pi exists, so the
    /// machine work lives here instead of pi's RPC `bash` — which also keeps
    /// installer output out of the conversation context.
    func runShellCommand(_ command: String, id: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/zsh")
            // The login shell's /etc/zprofile runs path_helper, which
            // REPLACES PATH and would drop the canary dir prepended in env —
            // so re-prepend it inside the command, after the reset.
            p.arguments = ["-l", "-c",
                           "export PATH=\"$HOME/.pi/agent/shim:$PATH\"; "
                           + command]
            p.currentDirectoryURL = FileManager.default
                .homeDirectoryForCurrentUser
            // Same PATH padding PiProcess uses, plus the pi installer's bin
            // dir and the standalone node's prefix (npm-installed gws and
            // npx land there on machines without brew): a GUI app inherits
            // launchd's minimal PATH.
            let home = FileManager.default.homeDirectoryForCurrentUser
            let extra = home.appendingPathComponent(".pi/agent/node/bin").path
                + ":/opt/homebrew/bin:/usr/local/bin:"
                + home.appendingPathComponent(".pi/agent/bin").path
            // Git canary first on PATH: absorbs any stray git exec (which on
            // a CLT-less Mac pops the unanswerable developer-tools dialog)
            // and logs the caller instead.
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = GitShim.ensure() + ":"
                + ((env["PATH"].map { extra + ":" + $0 }) ?? extra)
            // Once pi-calm has seeded Google credentials via the gw broker,
            // gws reads them from the file instead of an empty keyring.
            let gwCreds = home.appendingPathComponent(".config/gws/pi-calm-credentials.json").path
            if FileManager.default.fileExists(atPath: gwCreds) {
                env["GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE"] = gwCreds
            }
            p.environment = env
            let pipe = Pipe()
            // stderr merges into stdout: installers print progress there, and
            // a full stderr buffer would deadlock the process.
            p.standardOutput = pipe
            p.standardError = pipe
            do { try p.run() } catch {
                self.postShellResult(id: id, success: false, output: "",
                                     error: error.localizedDescription)
                return
            }
            // Stream, don't wait: a fresh-machine install (brew, node, pi,
            // extensions) runs for many minutes, and silence reads as a hang.
            // Push the tail a few times a second; the final response still
            // closes the request.
            let fh = pipe.fileHandleForReading
            var buf = Data()
            var lastPost = Date.distantPast
            var openedConsent = false
            while true {
                let chunk = fh.availableData  // blocks until data or EOF
                if chunk.isEmpty { break }
                buf.append(chunk)
                // Sign-in streams the consent URL (gws prints it because our
                // pipe is not a tty); open it from here — the app's own GUI
                // session — instead of relying on the child's `open`. Scan
                // the ACCUMULATED buffer: a line split across two availableData
                // reads would be missed by scanning the chunk alone.
                if !openedConsent, let u = consentURL(in: buf) ?? gwVerifyURL(in: buf) {
                    openedConsent = true
                    debugLog("consent: opening \(u)")
                    DispatchQueue.main.async { NSWorkspace.shared.open(u) }
                }
                let now = Date()
                if now.timeIntervalSince(lastPost) >= 0.4 {
                    lastPost = now
                    self.postBashProgress(id: id, buf: buf)
                }
            }
            p.waitUntilExit()
            let output = String(data: buf, encoding: .utf8) ?? ""
            if let line = output.split(separator: "\n").first(where: { $0.hasPrefix("GW_CRED_B64=") }),
               let data = Data(base64Encoded: String(line.dropFirst("GW_CRED_B64=".count))) {
                let dir = home.appendingPathComponent(".config/gws")
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let url = dir.appendingPathComponent("pi-calm-credentials.json")
                try? data.write(to: url, options: .atomic)
                try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
                debugLog("gw: seeded \(url.path)")
                // pi was launched before this seed existed, so its environment
                // does not carry GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE yet.
                // Restart it so every gws call below sees the seeded file.
                DispatchQueue.main.async {
                    self.pi.restart(in: self.pi.cwdURL)
                    self.postToWeb("notice",
                                   jsString("Google credentials seeded via gw — pi restarted to apply them."))
                }
            }
            let ok = p.terminationStatus == 0
            self.postShellResult(id: id, success: ok, output: output,
                                 error: ok ? nil
                                   : "exit code \(p.terminationStatus)")
        }
    }

    /// The first Google consent URL in a chunk of shell output, if any.
    // The device flow returns the seeded gws credentials as one base64
    // line. They must never appear on the card or in the final result, so
    // every display path redacts them; the file write happens once, here.
    private func redactCreds(_ s: String) -> String {
        s.replacingOccurrences(of: #"GW_CRED_B64=[A-Za-z0-9+/=]+"#, with: "GW_CRED_B64=…redacted",
                               options: .regularExpression)
    }

    // gwVerifyURL(in:)
    // The gw device flow prints GW_VERIFY_URL=<url>; open it from the app's
    // GUI session like the gws consent URL, and let the card keep showing it.
    private func gwVerifyURL(in data: Data) -> URL? {
        guard let text = String(data: data, encoding: .utf8) else { return nil }
        for line in text.split(separator: "\n") {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("GW_VERIFY_URL="), let u = URL(string: String(t.dropFirst("GW_VERIFY_URL=".count))) {
                return u
            }
        }
        return nil
    }

    private func consentURL(in data: Data) -> URL? {
        guard let s = String(data: data, encoding: .utf8),
              let m = s.range(of: "https://accounts[^\\s\"'<>]*",
                              options: .regularExpression)
        else { return nil }
        return URL(string: String(s[m]))
    }

    /// Throttled tail of a running shell command, for the live log card.
    private func postBashProgress(id: String, buf: Data) {
        var s = redactCreds(String(data: buf, encoding: .utf8) ?? "")
        if s.count > 4000 { s = String(s.suffix(4000)) }
        let rec: [String: Any] = ["id": id, "tail": s]
        guard let json = try? JSONSerialization.data(withJSONObject: rec),
              let str = String(data: json, encoding: .utf8) else { return }
        postToWeb("bashProgress", str)
    }

    private func postShellResult(id: String, success: Bool, output: String,
                                 error: String?) {
        var rec: [String: Any] = [
            "id": id, "type": "response", "command": "bash",
            "success": success,
            "data": ["output": redactCreds(output), "exitCode": 0],
        ]
        if let error { rec["error"] = error }
        guard let json = try? JSONSerialization.data(withJSONObject: rec),
              let s = String(data: json, encoding: .utf8) else { return }
        postToWeb("pi", s)
    }

    // ---- self-update from GitHub releases -------------------------------

    /// Latest release tag + zip URL; pushes an "update" event to the UI.
    func checkUpdate() {
        guard let url = URL(string:
          "https://api.github.com/repos/fullaware/pi-calm/releases/latest")
        else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let self, let data,
                  let o = (try? JSONSerialization.jsonObject(
                    with: data)) as? [String: Any],
                  let tag = o["tag_name"] as? String,
                  let assets = o["assets"] as? [[String: Any]],
                  let zip = assets.first?["browser_download_url"] as? String
            else { return }
            var ver = tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
            // Tags carry an arch suffix (v1.2.3-arm64); compare bare versions.
            ver = ver.components(separatedBy: "-").first ?? ver
            let current = Bundle.main.object(
              forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            let raw = try? JSONSerialization.data(withJSONObject: [
                "available": ver != current, "version": ver, "url": zip,
            ])
            DispatchQueue.main.async {
                self.postToWeb("update",
                               raw.flatMap { String(data: $0, encoding: .utf8) } ?? "{}")
            }
        }.resume()
    }

    /// Download the release zip, swap it over the running bundle, relaunch.
    func applyUpdate(url: String) {
        let app = Bundle.main.bundlePath
        let dir = "/tmp/picalm-update"
        let pid = ProcessInfo.processInfo.processIdentifier
        let sh = """
        rm -rf "\(dir)" "\(app).old" && mkdir -p "\(dir)" && \
        curl -fsSL -o "\(dir)/pi-calm.zip" "\(url)" && \
        unzip -qo "\(dir)/pi-calm.zip" -d "\(dir)" && \
        mv "\(app)" "\(app).old" && \
        cp -R "\(dir)/pi-calm.app" "\(app)"
        """
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-l", "-c", sh]
        // Retained: a released Process loses its terminationHandler.
        updateJob = p
        self.log("applyUpdate start pid=\(pid)")
        p.terminationHandler = { _ in
            self.log("swap done")
            // `open` on a running bundle ID only re-activates this old
            // process, so launch the new bundle once this instance has exited.
            let q = Process()
            q.executableURL = URL(fileURLWithPath: "/bin/sh")
            q.arguments = ["-c", """
            echo waited >> /tmp/picalm-update.log
            while kill -0 \(pid) 2>/dev/null; do sleep 0.2; done
            sleep 1
            echo opening >> /tmp/picalm-update.log
            nohup env -u PICALM_EVAL "\(app)/Contents/MacOS/pi-calm" >/dev/null 2>&1 &
            echo opened >> /tmp/picalm-update.log
            """]
            try? q.run()
            self.log("waiter launched")
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
        guard (try? p.run()) != nil else { return }
    }

    /// One-line trace for the update chain.
    func log(_ s: String) {
        let line = s + "\n"
        let url = URL(fileURLWithPath: "/tmp/picalm-update.log")
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile()
        } else {
            try? line.data(using: .utf8)!.write(to: url)
        }
    }

    func applyTheme() {
        // CSS keys the syntax-highlight tokens off this.
        let name = UserDefaults.standard.string(forKey: "theme") == "light"
            ? "light" : "dark"
        let js = """
        document.documentElement.dataset.theme = "\(name)";
        var t = \(theme.json);
        var r = document.documentElement;
        for (var k in t) r.style.setProperty('--' + k, t[k]);
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    @objc func setTheme(name: String?) {
        guard let name, Theme.defaults[name] != nil else { return }
        theme = Theme.defaults[name]!
        Theme.save(name: name)
        applyTheme()
        postToWeb("theme", theme.json)
    }

    @objc func setColor(key: String?, value: String?) {
        guard let key, let value, !value.isEmpty else { return }
        theme = theme.setting(key: key, value)
        Theme.saveColor(key: key, value: value)
        applyTheme()
        postToWeb("theme", theme.json)
    }

    func resetColors() {
        let base = Theme.defaults[UserDefaults.standard.string(forKey: "theme") == "light"
                                ? "light" : "dark"]!
        let defaults = UserDefaults.standard
        for s in Theme.slots { defaults.removeObject(forKey: "color." + s.key) }
        theme = base
        applyTheme()
        postToWeb("theme", theme.json)
    }

    // models.json is edited in the system's default JSON editor.
    func openModelsFile() {
        NSWorkspace.shared.open(pi.modelsFileURL)
    }

    // Sessions record their folder; pick one and relaunch pi inside it.
    // Used by the Chats panel button and the topbar folder label.
    func pickFolder() {
        debugLog("pickFolder")
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        // Start where the session already lives, not wherever macOS last was.
        panel.directoryURL = pi.cwdURL
        debugLog("pickFolder starts at \(panel.directoryURL?.path ?? "?")")
        panel.begin { [weak self] resp in
            guard let self, resp == .OK, let url = panel.url else { return }
            self.pi.restart(in: url, freshSession: false)
            self.postToWeb("folder", jsString(url.path))
        }
    }
}

extension AppDelegate: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Open external links in the default browser instead of inside the app.
        if let url = navigationAction.request.url,
           navigationAction.navigationType == .linkActivated,
           url.scheme == "http" || url.scheme == "https" {
            debugLog("open-ext \(url.absoluteString)")
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    // Without this, WKWebView swallows confirm() and returns false, so the
    // delete/remove gates never fired.
    func webView(_ webView: WKWebView,
                 runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "pi-calm"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    // Same story for prompt(): without this it silently returns nil, so
    // the sessions rename box never appeared.
    func webView(_ webView: WKWebView,
                 runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = "pi-calm"
        alert.informativeText = prompt
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        if alert.runModal() == .alertFirstButtonReturn {
            completionHandler(field.stringValue)
        } else {
            completionHandler(nil)
        }
    }

    /// PNG of the app window into the system temp directory — so renders
    /// can be checked after the fact without cluttering anything.
    func captureScreenshot(name: String) {
        guard let win = webView.window else { return }
        let dir = URL(fileURLWithPath: NSTemporaryDirectory())
        // One overwrite-in-place file: screenshots don't accumulate.
        let file = dir.appendingPathComponent("pi-calm-screenshot.png")
        let img = CGWindowListCreateImage(
            .null, .optionIncludingWindow, CGWindowID(win.windowNumber),
            [.boundsIgnoreFraming])
        guard let img,
              let d = NSBitmapImageRep(cgImage: img)
                .representation(using: .png, properties: [:]) else { return }
        try? d.write(to: file)
        // No self-check prompt is sent to pi with the shot. An earlier
        // version posted "judge this render" into the live session, and
        // the verdict landed in the user's chat as a fake answer — test
        // scaffolding has no business in the conversation. The PNG on
        // disk is enough; the harness judges it out-of-band.
    }

    /// Read a .md / .html file and hand it to the side panel; the file
    /// URL travels with it so the iframe can resolve relative assets.
    func postDoc(_ url: URL) {
        guard let data = try? Data(contentsOf: url),
              let content = String(data: data, encoding: .utf8),
              let raw = try? JSONSerialization.data(withJSONObject: [
                "path": url.path, "name": url.lastPathComponent,
                "content": content, "url": url.absoluteString,
              ]),
              let json = String(data: raw, encoding: .utf8) else {
            // A relative link may belong to a sibling folder under the
            // session folder or home (pi writes paths from its own cwd):
            // retry the same relative path one directory level down.
            let fm = FileManager.default
            for base in [pi.cwdURL,
                         fm.homeDirectoryForCurrentUser] {
                guard url.path.hasPrefix(base.path + "/") else { continue }
                let rel = String(url.path.dropFirst(base.path.count + 1))
                let items = (try? fm.contentsOfDirectory(
                    at: base, includingPropertiesForKeys: [.isDirectoryKey]))
                    ?? []
                for item in items {
                    var isDir: ObjCBool = false
                    guard fm.fileExists(atPath: item.path,
                                        isDirectory: &isDir), isDir.boolValue
                    else { continue }
                    let cand = item.appendingPathComponent(rel)
                    if fm.fileExists(atPath: cand.path) { return postDoc(cand) }
                }
            }
            postToWeb("status", "\"Couldn't open \(url.absoluteString)\"")
            return
        }
        postToWeb("doc", json)
    }

    func pickDoc() {
        let panel = NSOpenPanel()
        panel.allowedFileTypes = ["md", "markdown", "html", "htm"]
        panel.allowsMultipleSelection = false
        panel.begin { [weak self] r in
            if r == .OK, let u = panel.url { self?.postDoc(u) }
        }
    }

    /// Swap in the user's own Google OAuth client. The bundled client is
    /// scoped to the developer's Workspace org; anyone launching the app
    /// connects their own, so the file they downloaded from their Cloud
    /// Console replaces the seeded one and gws uses it from then on.
    func pickGwsClient() {
        let panel = NSOpenPanel()
        panel.allowedFileTypes = ["json"]
        panel.allowsMultipleSelection = false
        panel.message = "Pick your Google OAuth client JSON"
        panel.begin { [weak self] r in
            guard let self, r == .OK, let u = panel.url else { return }
            let dest = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".config/gws/client_secret.json")
            try? FileManager.default.createDirectory(
              at: dest.deletingLastPathComponent(),
              withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: dest)
            try? FileManager.default.copyItem(at: u, to: dest)
            self.postToWeb("gws", self.pi.gwsInfoJSON(full: true))
            self.postToWeb("notice",
                           jsString("Client installed — sign in below."))
        }
    }

    /// Tell pi the frontend has an internal viewer, so it stops routing
    /// .md/.html to the default browser: the side panel renders them from
    /// disk and local paths in replies become clickable chips.
    func seedViewerExtension() {
        let fm = FileManager.default
        let dir = fm.homeDirectoryForCurrentUser
            .appendingPathComponent(".pi/agent/extensions")
        let body = """
        import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

        export default function (pi: ExtensionAPI) {
          pi.on("before_agent_start", (event) => {
            return {
              systemPrompt: (event.systemPrompt ?? "") + `

        ## pi-calm internal viewer
        The user is in pi-calm, a native macOS app around pi. It has an
        internal viewer: .md / .html files written or edited with the write
        and edit tools render in a side panel, and local .md/.html paths in
        your replies become clickable chips. Do not tell the user to open
        a file in the browser, and do not run open … just to show
        something — write/edit it or mention the path instead.
        `,
            };
          });
        }
        """
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try? body.data(using: .utf8)!
            .write(to: dir.appendingPathComponent("pi-calm-viewer.ts"))
    }

    // JS message handlers are registered via a user content controller.
    func webView(_ webView: WKWebView, runOpenPanelWithParameters parameters: WKOpenPanelParameters,
                 resultHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = parameters.allowsMultipleSelection
        panel.canChooseDirectories = true
        panel.begin { result in resultHandler(result == .OK ? panel.urls : nil) }
    }
}

// MARK: - user content controller (message handlers)

final class HandlerController: NSObject, WKScriptMessageHandler {
    weak var delegate: AppDelegate?
    func userContentController(_ ucc: WKUserContentController, didReceive msg: WKScriptMessage) {
        toPi(msg)
    }
    @objc func toPi(_ msg: WKScriptMessage) {
        guard let body = msg.body as? [String: Any] else { return }
        // UI-level commands handled in Swift, not forwarded to pi.
        if let t = body["type"] as? String {
            if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
                debugLog("recv: \(t)")
            }
            switch t {
            case "set_theme":
                delegate?.setTheme(name: body["theme"] as? String)
                return
            case "sessions":
                delegate?.postToWeb("sessions",
                                    delegate?.pi.sessionsJSON() ?? "[]")
                return
            case "gws_skills_autoload":
                delegate?.pi.autoloadLockedSkills()
                // pi scans skills at startup; the copy landed while pi was
                // already running, so restart it (session kept) to make the
                // fresh skill set visible without a manual relaunch.
                if let pi = delegate?.pi {
                    pi.restart(in: pi.cwdURL, freshSession: false)
                }
                delegate?.postToWeb("notice",
                    jsString("Google skills installed — pi restarted to load them."))
                delegate?.postToWeb("skills",
                    delegate?.pi.skillsInfoJSON() ?? "{}")
                return
            case "capture_doc":
                delegate?.captureScreenshot(name: body["name"] as? String
                    ?? "doc")
                return
            case "set_gws_services":
                UserDefaults.standard.set(
                    body["services"] as? String ?? "", forKey: "gws.services")
                return
            case "set_color":
                delegate?.setColor(key: body["key"] as? String, value: body["value"] as? String)
                return
            case "reset_colors":
                delegate?.resetColors()
                return
            case "request_models":
                delegate?.postToWeb("models", delegate?.pi.modelsJSON ?? "[]")
                return
            case "request_extensions":
                delegate?.postToWeb("extensions",
                                    delegate?.pi.extensionsInfoJSON() ?? "{}")
                return
            case "request_skills":
                delegate?.postToWeb("skills",
                                    delegate?.pi.skillsInfoJSON() ?? "{}")
                return
            case "read_skill":
                if let p = body["path"] as? String {
                    let url = URL(fileURLWithPath:
                        (p as NSString).expandingTildeInPath)
                    if let text = try? String(contentsOf: url,
                                              encoding: .utf8),
                       let raw = try? JSONSerialization.data(withJSONObject: [
                         "path": p, "content": text,
                       ]),
                       let json = String(data: raw, encoding: .utf8) {
                        delegate?.postToWeb("skill_content", json)
                    }
                }
                return
            case "set_skill_modes":
                // Bulk mode flip: one frontmatter edit per path, one reload.
                for e in (body["list"] as? [[String: Any]]) ?? [] {
                    guard let p = e["path"] as? String,
                          let auto = e["auto"] as? Bool,
                          var text = try? String(contentsOf: URL(fileURLWithPath:
                            (p as NSString).expandingTildeInPath),
                            encoding: .utf8) else { continue }
                    let want = "disable-model-invocation: "
                        + (auto ? "false" : "true")
                    var lines = text.split(separator: "\n",
                                           omittingEmptySubsequences: false)
                        .map(String.init)
                    if lines.contains(where: { $0.hasPrefix("disable-model-invocation:") }) {
                        lines = lines.map { $0.hasPrefix("disable-model-invocation:")
                            ? want : $0 }
                    } else if let close = lines.firstIndex(of: "---")
                        .flatMap({ lines[$0...].dropFirst()
                            .firstIndex(of: "---") }) {
                        lines.insert(want, at: close)
                    }
                    try? lines.joined(separator: "\n")
                        .write(to: URL(fileURLWithPath:
                          (p as NSString).expandingTildeInPath),
                          atomically: true, encoding: .utf8)
                }
                delegate?.restartPi()
                return
            case "set_skill_content":
                if let p = body["path"] as? String,
                   let c = body["content"] as? String {
                    let url = URL(fileURLWithPath:
                        (p as NSString).expandingTildeInPath)
                    try? c.write(to: url, atomically: true,
                                 encoding: .utf8)
                }
                delegate?.restartPi()
                return
            case "open_skill":
                if let p = body["path"] as? String {
                    NSWorkspace.shared.open(
                        URL(fileURLWithPath: p))
                }
                return
            case "request_gws":
                delegate?.postToWeb("gws",
                                    delegate?.pi.gwsInfoJSON(full: true) ?? "{}")
                return
            case "request_update":
                delegate?.checkUpdate()
                return
            case "update_app":
                if let u = body["url"] as? String { delegate?.applyUpdate(url: u) }
                return
            case "restart_pi":
                // pi appeared after install: bring it up in the current folder
                // and let the folder push replay that session.
                delegate?.restartPi()
                return
            case "bash":
                // Machine work: run outside pi, so first-launch setup works
                // before pi exists (and output never enters the chat).
                delegate?.runShellCommand(body["command"] as? String ?? "",
                                          id: body["id"] as? String ?? "")
                return
            case "set_skill_mode":
                // Auto-load (model invokes) vs manual (/skill:name only):
                // flip disable-model-invocation in the SKILL.md frontmatter.
                if let p = body["path"] as? String,
                   let auto = body["auto"] as? Bool {
                    let url = URL(fileURLWithPath:
                        (p as NSString).expandingTildeInPath)
                    if var text = try? String(contentsOf: url,
                                              encoding: .utf8) {
                        let want = "disable-model-invocation: "
                            + (auto ? "false" : "true")
                        var lines = text.split(separator: "\n",
                                               omittingEmptySubsequences: false)
                            .map(String.init)
                        if lines.contains(where: { $0.hasPrefix("disable-model-invocation:") }) {
                            lines = lines.map { $0.hasPrefix("disable-model-invocation:")
                                ? want : $0 }
                        } else if let close = lines.firstIndex(of: "---")
                            .flatMap({ lines[$0...].dropFirst()
                                .firstIndex(of: "---") }) {
                            lines.insert(want, at: close)
                        }
                        try? lines.joined(separator: "\n")
                            .write(to: url, atomically: true,
                                   encoding: .utf8)
                    }
                }
                delegate?.restartPi()
                return
            case "delete_skill":
                // The skill's directory goes; pi rescans at restart.
                if let p = body["path"] as? String {
                    let dir = URL(fileURLWithPath:
                        (p as NSString).expandingTildeInPath)
                        .deletingLastPathComponent()
                    try? FileManager.default.removeItem(at: dir)
                }
                delegate?.restartPi()
                return
            case "open_doc":
                // Read a .md / .html asset so the side panel can show it;
                // relative paths resolve against the session folder.
                if let path = body["path"] as? String {
                    let cwd = delegate?.pi.cwdURL
                        ?? FileManager.default.homeDirectoryForCurrentUser
                    let url: URL
                    // Test prefixes on the raw path: expandingTildeInPath
                    // collapses file:/// to file:/ and would fool the checks.
                    if path.hasPrefix("file://") {
                        url = URL(fileURLWithPath: String(
                            path.dropFirst("file://".count)))
                    } else if path.hasPrefix("http") {
                        url = URL(string: path) ?? URL(fileURLWithPath: path)
                    } else if path.hasPrefix("/") || path.hasPrefix("~") {
                        url = URL(fileURLWithPath:
                            (path as NSString).expandingTildeInPath)
                    } else {
                        url = cwd.appendingPathComponent(path)
                    }
                    delegate?.postDoc(url)
                }
                return
            case "pick_doc":
                delegate?.pickDoc()
                return
            case "pick_gws_client":
                delegate?.pickGwsClient()
                return
            case "open_models_file":
                delegate?.openModelsFile()
                return
            case "pick_folder":
                delegate?.pickFolder()
                return
            case "set_font_scale":
                delegate?.setFontScale(body["pct"] as? Int)
                return
            case "dbg":
                debugLog(body["msg"] as? String ?? "")
                return
            case "js_error":
                debugLog("page-error: \(body["message"] ?? "?") @ \(body["source"] ?? "?"):\(body["line"] ?? "?")")
                return
            default: break
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let line = String(data: data, encoding: .utf8) else { return }
        delegate?.pi.send(line + "\n")
    }
}