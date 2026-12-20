import AppKit
import WebKit

// Pi Calm — a native macOS shell around `pi --mode rpc`.
// The whole UI is one WKWebView (index.html); Swift is only the glue:
// spawn pi, pipe JSONL both ways, answer window.titlebar.

final class AppDelegate: NSObject, NSApplicationDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 980, height: 720),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
    let pi = PiProcess()
    var theme: Theme = .load()
    let handlers = HandlerController()
    var webView: WKWebView!

    func applicationDidFinishLaunching(_ note: Notification) {
        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        config.userContentController.addUserScript(WKUserScript(
            source: """
            window.picalmSend = function (obj) {
                window.webkit.messageHandlers.toPi.postMessage(obj);
            };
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
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        window.title = "Pi Calm"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)

        pi.onLine = { [weak self] line in
            DispatchQueue.main.async { self?.postToWeb("pi", line) }
        }
        pi.start()
        pi.selfCheckModelsFileText()

        applyTheme()
        window.makeFirstResponder(webView)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, didFinish: WKNavigation!) {
        postToWeb("theme", theme.json)
        // Push the model list whenever it arrives (pi may answer after load).
        postToWeb("models", pi.modelsJSON)
    }

    // JS -> Swift
    func postToWeb(_ type: String, _ payload: String) {
        let js = "window.picalm && window.picalm.\(type)(\(payload))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func applyTheme() {
        let js = """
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

    func writeModelsFile(_ text: String?) {
        guard let text else { postToWeb("models_msg", "\"Nothing to save.\""); return }
        if let err = pi.writeModelsFile(text) {
            postToWeb("models_msg", "\(jsString(err))")
            return
        }
        postToWeb("models_msg", "\"Saved. Restart Pi to pick up the change.\"")
        pi.send("{\"id\":\"models\",\"type\":\"get_available_models\"}\n")
    }
}

// Minimal JSON string escaping for the tiny values pushed from Swift.
func jsString(_ s: String) -> String {
    var out = "\""
    for c in s {
        switch c {
        case "\"": out.append("\\\"")
        case "\\": out.append("\\\\")
        case "\n": out.append("\\n")
        case "\r": out.append("\\r")
        case "\t": out.append("\\t")
        default: out.append(c)
        }
    }
    return out + "\""
}

extension AppDelegate: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Open external links in the default browser instead of inside the app.
        if let url = navigationAction.request.url,
           navigationAction.navigationType == .linkActivated,
           url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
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
            switch t {
            case "set_theme":
                delegate?.setTheme(name: body["theme"] as? String)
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
            case "read_models_file":
                // Passed as a JSON string literal: the pretty-printed file has
                // newlines inside string values, which break a bare expression.
                delegate?.postToWeb("models_file",
                                    jsString(delegate?.pi.modelsFileText() ?? "{}"))
                return
            case "write_models_file":
                guard let text = body["text"] as? String else {
                    delegate?.postToWeb("models_msg", "\"Nothing to save.\"")
                    return
                }
                delegate?.writeModelsFile(text)
                return
            default: break
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let line = String(data: data, encoding: .utf8) else { return }
        delegate?.pi.send(line + "\n")
    }
}