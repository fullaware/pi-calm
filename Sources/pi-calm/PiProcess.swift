import Foundation

// Spawns `pi --mode rpc` and pipes JSONL both ways.
// stdout is split on LF only (U+2028/2029 are valid inside JSON strings).
// Also watches for get_available_models responses to cache the model list
// for the UI, and get_state to keep the current model name.

final class PiProcess {
    var process: Process?
    var onLine: ((String) -> Void)?
    var stdin: FileHandle?
    var buffer = Data()
    var modelsJSON = "[]"
    var currentModel: String?
    private let queue = DispatchQueue(label: "pi-calm.pi")

    var piPath: String {
        if let p = ProcessInfo.processInfo.environment["PI_PATH"] { return p }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return "\(home)/.pi/agent/bin/pi"
    }

    // ~/.pi/agent/models.json — the user's own providers and models.
    var modelsFileURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".pi/agent/models.json")
    }

    // Pretty-printed contents for the in-app editor; "{}" when unreadable.
    func modelsFileText() -> String {
        guard let data = try? Data(contentsOf: modelsFileURL),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let raw = try? JSONSerialization.data(withJSONObject: obj,
                                                    options: [.prettyPrinted, .sortedKeys])
        else { return "{}" }
        return String(data: raw, encoding: .utf8) ?? "{}"
    }

    // Self-check: the editor payload must survive a round trip through JS.
    // Pretty-printed JSON has newlines inside string values, so it can only be
    // sent as a string literal, never as a bare expression.
    func selfCheckModelsFileText() {
        let text = modelsFileText()
        let escaped = jsString(text)
        guard let data = escaped.data(using: .utf8),
              let unescaped = (try? JSONSerialization.jsonObject(with: data)) as? String,
              unescaped == text else {
            NSLog("pi-calm: models file JS round trip failed")
            return
        }
    }

    // Validate + write the editor contents. Returns an error message or nil.
    // A .bak sits next to it so a bad edit is recoverable by hand.
    func writeModelsFile(_ text: String) -> String? {
        guard let data = text.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return "Not valid JSON." }
        guard let providers = obj["providers"] as? [String: Any] else {
            return "Expected a top-level \"providers\" object."
        }
        for (name, p) in providers {
            let pv = p as? [String: Any] ?? [:]
            if (pv["baseUrl"] as? String)?.isEmpty != false {
                return "Provider \"\(name)\" has no baseUrl."
            }
            let models = pv["models"] as? [Any] ?? []
            for (i, m) in models.enumerated() {
                let mv = m as? [String: Any] ?? [:]
                if (mv["id"] as? String)?.isEmpty != false {
                    return "Model \(i + 1) in provider \"\(name)\" has no id."
                }
            }
        }
        let backup = modelsFileURL.appendingPathExtension("bak")
        try? FileManager.default.removeItem(at: backup)
        // .copyItem fails when the destination exists; plain copy lets the
        // previous backup be replaced instead.
        try? FileManager.default.copyItem(at: modelsFileURL, to: backup)
        do { try text.write(to: modelsFileURL, atomically: true, encoding: .utf8) }
        catch { return "Could not write: \(error.localizedDescription)" }
        return nil
    }

    func start() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        // Login shell: picks up the user's PATH (nvm/homebrew node etc.).
        p.arguments = ["-l", "-c", "exec \"\(piPath)\" --mode rpc --continue"
            // One session store for the whole system: sessions are grouped by
            // working directory by default, which would fragment the history.
            , "--session-dir", FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".pi/agent/sessions").path]
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("projects")   // new assets live here

        let out = Pipe(), err = Pipe()
        p.standardInput = Pipe()
        p.standardOutput = out
        p.standardError = err
        stdin = p.standardInput as? FileHandle

        out.fileHandleForReading.readabilityHandler = { [weak self] fh in
            guard let self else { return }
            self.queue.async { self.consume(fh) }
        }
        err.fileHandleForReading.readabilityHandler = { fh in
            let s = fh.availableData
            if !s.isEmpty { FileHandle.standardError.write(s) }
        }
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async { self?.onLine?("{\"type\":\"pi_exit\"}") }
        }
        do { try p.run() } catch {
            onLine?("{\"type\":\"pi_error\",\"error\":\"\(error.localizedDescription)\"}")
            return
        }
        process = p
        // Ask for the model list as soon as pi is up.
        send("{\"id\":\"models\",\"type\":\"get_available_models\"}\n")
        send("{\"id\":\"state\",\"type\":\"get_state\"}\n")
    }

    func send(_ line: String) {
        guard let data = line.data(using: .utf8) else { return }
        stdin?.write(data)
    }

    private func consume(_ fh: FileHandle) {
        buffer.append(fh.availableData)
        while let nl = buffer.firstIndex(of: 0x0A) {
            let lineData = buffer[buffer.startIndex..<nl]
            buffer = buffer[buffer.index(after: nl)...]
            guard let line = String(data: lineData, encoding: .utf8)?
                .trimmingCharacters(in: .whitespaces), !line.isEmpty else { continue }
            inspect(line)
            onLine?(line)
        }
    }

    // Cache model list + current model for the settings UI.
    private func inspect(_ line: String) {
        guard let d = line.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              obj["type"] as? String == "response", obj["success"] as? Bool == true,
              let id = obj["id"] as? String else { return }
        if id == "models", let data = obj["data"] as? [String: Any], data["models"] != nil,
           let raw = try? JSONSerialization.data(withJSONObject: data["models"]!) {
            modelsJSON = String(data: raw, encoding: .utf8) ?? modelsJSON
            DispatchQueue.main.async { self.onLine?("{\"type\":\"models_ready\"}") }
        }
        if id == "state", let data = obj["data"] as? [String: Any],
           let model = data["model"] as? [String: Any],
           let name = model["name"] as? String ?? (model["id"] as? String) {
            currentModel = name
        }
    }
}