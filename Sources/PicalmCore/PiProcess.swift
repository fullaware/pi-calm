import Foundation

// PICALM_DEBUG=1 appends RPC traffic to /tmp/picalm-debug.log.
public func debugLog(_ s: String) {
    let url = URL(fileURLWithPath: "/tmp/picalm-debug.log")
    guard let fh = try? FileHandle(forWritingTo: url) else {
        try? "".write(to: url, atomically: true, encoding: .utf8)
        guard let fh2 = try? FileHandle(forWritingTo: url) else { return }
        fh2.write((s + "\n").data(using: .utf8)!)
        return
    }
    defer { try? fh.close() }
    fh.seekToEndOfFile()
    fh.write((s + "\n").data(using: .utf8)!)
}

// Spawns `pi --mode rpc` and pipes JSONL both ways.
// stdout is split on LF only (U+2028/2029 are valid inside JSON strings).
// Also watches for get_available_models responses to cache the model list
// for the UI, and get_state to keep the current model name.

public final class PiProcess {
    public init() {}

    public var process: Process?
    public var onLine: ((String) -> Void)?
    public var stdin: FileHandle?
    public var buffer = Data()
    public var modelsJSON = "[]"
    public var currentModel: String?
    // Working directory for the pi child. Sessions record their folder; the
    // folder picker restarts pi in a new one.
    public var cwdURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("projects")
    private var restarting = false
    private let queue = DispatchQueue(label: "pi-calm.pi")

    var piPath: String {
        if let p = ProcessInfo.processInfo.environment["PI_PATH"] { return p }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        // The official installer puts pi in ~/.pi/agent/bin; homebrew puts it
        // in the prefix. Probe both before falling back.
        let candidates = ["\(home)/.pi/agent/bin/pi",
                          "/opt/homebrew/bin/pi", "/usr/local/bin/pi"]
        return candidates.first {
            FileManager.default.isExecutableFile(atPath: $0)
        } ?? candidates[0]
    }

    // ~/.pi/agent/models.json — the user's own providers and models. Opened
    // in the system default editor; "Reload list" re-queries pi afterwards.
    public var modelsFileURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".pi/agent/models.json")

    // ~/.pi/agent: installed extension packages + versions come from
    // settings.json; directory-based extensions live under extensions/.
    public var agentDirURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".pi/agent")

    /// gws's own credential store; pi reads it from there by default, so
    /// token refreshes stay live instead of freezing in an exported snapshot.
    public var gwsAuthFileURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".config/gws/credentials.enc")

    /// Is the harness itself installed?
    public var piPresent: Bool {
        FileManager.default.isExecutableFile(atPath: piPath)
    }

    /// Discovered skills: directories with a SKILL.md under the user skill
    /// locations, with name/description from the frontmatter.
    private func cleanFront(_ s: Substring) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
    }

    /// Session inventory in Swift: the fields the UI reads off each chat
    /// (path, cwd, title, counts, mtime, model, tokens), newest first.
    public func sessionsJSON() -> String {
        let fm = FileManager.default
        let root = fm.homeDirectoryForCurrentUser
            .appendingPathComponent(".pi/agent/sessions")
        guard let en = fm.enumerator(at: root,
            includingPropertiesForKeys: [.contentModificationDateKey])
        else { return "[]" }
        var files: [URL] = []
        for case let u as URL in en where u.pathExtension == "jsonl" {
            files.append(u)
        }
        func mtime(_ u: URL) -> Date {
            (try? u.resourceValues(forKeys: [.contentModificationDateKey])
                .contentModificationDate) ?? .distantPast
        }
        files.sort { mtime($0) > mtime($1) }
        var out: [[String: Any]] = []
        for f in files.prefix(20) {
            guard let text = try? String(contentsOf: f, encoding: .utf8)
            else { continue }
            var cwd = "", first = "", model = "", prov = "", name = ""
            var n = 0, tok = 0
            for line in text.split(separator: "\n") {
                guard let d = (try? JSONSerialization.jsonObject(
                    with: Data(line.utf8))) as? [String: Any] else { continue }
                let type = d["type"] as? String ?? ""
                if type == "session" { cwd = d["cwd"] as? String ?? "" }
                if type == "model_change" {
                    model = d["modelId"] as? String ?? ""
                    prov = d["provider"] as? String ?? ""
                }
                if type == "session_info" {
                    // pi's own rename (set_session_name / --name); last wins.
                    let n = (d["name"] as? String ?? "")
                        .trimmingCharacters(in: .whitespaces)
                    if !n.isEmpty { name = n }
                }
                guard let m = d["message"] as? [String: Any] else { continue }
                let role = m["role"] as? String ?? ""
                if role == "user" || role == "assistant" { n += 1 }
                if role == "user" && first.isEmpty {
                    if let s = m["content"] as? String { first = s }
                    else if let a = m["content"] as? [Any] {
                        first = a.compactMap {
                            ($0 as? [String: Any])?["text"] as? String
                        }.joined(separator: " ")
                    }
                }
                if let u = m["usage"] as? [String: Any] {
                    tok = (u["input"] as? Int ?? 0)
                        + (u["cacheRead"] as? Int ?? 0)
                        + (u["cacheWrite"] as? Int ?? 0)
                }
            }
            let title = first
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespaces)
            out.append([
                "path": f.path, "cwd": cwd,
                "title": title.isEmpty ? "(chat)" : String(title.prefix(70)),
                "count": n, "mtime": Int(mtime(f).timeIntervalSince1970),
                "model": model, "provider": prov, "tokens": tok,
                "name": name,
            ])
        }
        guard let raw = try? JSONSerialization.data(withJSONObject: out),
              let s = String(data: raw, encoding: .utf8) else { return "[]" }
        return s
    }

    /// Flip disable-model-invocation to false for exactly the skills that
    /// skills-lock.json lists: npx skills add marks them manual, and pi-calm
    /// wants the gws set auto-loaded.
    public func autoloadLockedSkills() {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        guard let lockText = try? String(
                contentsOf: home.appendingPathComponent("skills-lock.json"),
                encoding: .utf8),
            let lock = (try? JSONSerialization.jsonObject(
                with: Data(lockText.utf8))) as? [String: Any],
            let skills = lock["skills"] as? [String: Any] else { return }
        let want = "disable-model-invocation: false"
        for name in skills.keys {
            let p = home.appendingPathComponent(".agents/skills/\(name)/SKILL.md")
            guard let text = try? String(contentsOf: p, encoding: .utf8) else {
                continue
            }
            var lines = text.split(separator: "\n",
                                   omittingEmptySubsequences: false)
                .map(String.init)
            if lines.contains(where: { $0.hasPrefix("disable-model-invocation:") }) {
                lines = lines.map { $0.hasPrefix("disable-model-invocation:")
                    ? want : $0 }
            } else if let close = lines.firstIndex(of: "---").flatMap({
                lines[$0...].dropFirst().firstIndex(of: "---")
            }) {
                lines.insert(want, at: close)
            } else { continue }
            try? lines.joined(separator: "\n")
                .write(to: p, atomically: true, encoding: .utf8)
        }
    }

    public func skillsInfoJSON() -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser
        var seen = Set<String>()
        var list: [[String: Any]] = []
        for dir in [home.appendingPathComponent(".agents/skills"),
                    home.appendingPathComponent(".pi/agent/skills")] {
            guard let items = try? FileManager.default.contentsOfDirectory(
                at: dir, includingPropertiesForKeys: nil) else { continue }
            for item in items.sorted(by: {
                $0.lastPathComponent < $1.lastPathComponent
            }) {
                let sk = item.appendingPathComponent("SKILL.md")
                guard let text = try? String(contentsOf: sk,
                                             encoding: .utf8) else { continue }
                var name = item.lastPathComponent
                var desc = ""
                var manual = false
                var inFront = false
                for line in text.split(separator: "\n").prefix(60) {
                    let t = String(line)
                    if t.trimmingCharacters(in: .whitespaces) == "---" {
                        if inFront { break }
                        inFront = true
                        continue
                    }
                    if !inFront { continue }
                    if t.hasPrefix("name:") {
                        name = cleanFront(t.dropFirst(5))
                    } else if t.hasPrefix("description:") {
                        desc = cleanFront(t.dropFirst(12))
                    } else if t.hasPrefix("disable-model-invocation:") {
                        manual = cleanFront(
                            t.dropFirst("disable-model-invocation:".count))
                            == "true"
                    }
                }
                if seen.contains(name) { continue }
                seen.insert(name)
                list.append(["name": name, "desc": desc,
                             "path": sk.path, "manual": manual,
                             "tokens": text.count / 4,
                             // pi advertises name+description+path for every
                             // discovered skill, even disable-model-invocation
                             // ones — this is the always-on cost.
                             "front": (name.count + desc.count) / 4])
            }
        }
        guard let raw = try? JSONSerialization.data(
          withJSONObject: ["skills": list]) else { return "{}" }
        return String(data: raw, encoding: .utf8) ?? "{}"
    }

    /// Seed gws's OAuth client from the bundle on machines that never ran
    /// `gws auth setup`, so sign-in works without gcloud.
    public func seedGwsClientSecret() {
        let dest = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config/gws/client_secret.json")
        guard !FileManager.default.fileExists(atPath: dest.path) else { return }
        guard let src = Bundle.main.url(forResource: "client_secret",
                                        withExtension: "json") else { return }
        try? FileManager.default.createDirectory(
          at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.copyItem(at: src, to: dest)
    }

    public func gwsInfoJSON(full: Bool = false) -> String {
        let exists = FileManager.default.fileExists(atPath: gwsAuthFileURL.path)
        func has(_ name: String) -> Bool {
            // npm's standalone node keeps its own prefix, so a sudo-free
            // install lands there; brew prefixes cover the rest.
            let home = FileManager.default.homeDirectoryForCurrentUser.path
            return ["\(home)/.pi/agent/bin/",
                    "\(home)/.pi/agent/node/bin/",
                    "/opt/homebrew/bin/", "/usr/local/bin/"].contains {
                FileManager.default.isExecutableFile(
                    atPath: $0 + name)
            }
        }
        var obj: [String: Any] = [
            "authFile": gwsAuthFileURL.path, "exists": exists,
            "gws": has("gws"),
            "brew": has("brew"), "pi": piPresent,
        ]
        if full {
            // One brew call: installed vs latest per token, for formula and
            // cask alike (auto-update casks stay "outdated" in brew outdated
            // but still gain a newer tap version).
            obj["brewVersion"] = brewRun(["--version"])
                .split(separator: "\n").first.map(String.init) ?? ""
            obj["piVersion"] = piPresent
                ? runAt(piPath, ["--version"])
                    .split(separator: "\n").first.map(String.init) ?? ""
                : ""
            var versions: [String: String] = [:]
            var updates: [String] = []
            let infoOut = brewRun([
                "info", "--json=v2", "googleworkspace-cli",
            ])
            if let obj = (try? JSONSerialization.jsonObject(
                with: Data(infoOut.utf8))) as? [String: Any] {
                func note(_ token: String, _ installed: String?,
                          _ latest: String?) {
                    guard let installed, !installed.isEmpty else { return }
                    versions[token] = installed
                    if let latest, latest != installed {
                        updates.append(token + " " + installed + " → " + latest)
                    }
                }
                for f in (obj["formulae"] as? [[String: Any]]) ?? [] {
                    let t = (f["token"] as? String)
                        ?? (f["name"] as? String) ?? ""
                    var inst: String?
                    if let arr = f["installed"] as? [[String: Any]],
                       let v = arr.first?["version"] as? String { inst = v }
                    let lat = (f["versions"] as? [String: Any])?["stable"] as? String
                    note(t, inst, lat)
                }
                for c in (obj["casks"] as? [[String: Any]]) ?? [] {
                    note(c["token"] as? String ?? "",
                         c["installed"] as? String, c["version"] as? String)
                }
            }
            obj["versions"] = versions
            obj["updates"] = updates
            obj["services"] = UserDefaults.standard.string(forKey: "gws.services")
                ?? "gmail,calendar,drive,docs,sheets"
            obj["okAt"] = UserDefaults.standard.double(forKey: "gws.okAt")
            // A real API call, not `auth status` (which reports token_valid
            // even when the refresh token is dead): this is how the user
            // finds out the stored token expired.
            let prof = gwsRun([
                "gmail", "users", "getProfile",
                "--params", "{\"userId\":\"me\"}",
            ])
            let all = prof.out + prof.err
            // gws prints a keyring notice on stderr; the JSON starts at the
            // first brace.
            let jsonPart = prof.out
            let slice = jsonPart.range(of: "{").map { String(jsonPart[$0.lowerBound...]) } ?? ""
            if prof.ok,
              let o = (try? JSONSerialization.jsonObject(
                with: Data(slice.utf8))) as? [String: Any],
              let email = o["emailAddress"] as? String {
                obj["token"] = ["state": "ok", "email": email]
                // Proof of life: the UI derives the token's remaining
                // window from this stamp (gws exposes no expiry itself).
                UserDefaults.standard.set(
                  Date().timeIntervalSince1970, forKey: "gws.okAt")
            } else if all.contains("invalid_grant") || all.contains("401") {
                obj["token"] = ["state": "expired"]
            } else {
                obj["token"] = ["state": "error"]
            }
        }
        guard let raw = try? JSONSerialization.data(withJSONObject: obj)
        else { return "{}" }
        return String(data: raw, encoding: .utf8) ?? "{}"
    }

    private func gwsRun(_ args: [String]) -> (out: String, err: String, ok: Bool) {
        let bin = ["/opt/homebrew/bin/gws", "/usr/local/bin/gws"].first {
            FileManager.default.isExecutableFile(atPath: $0)
        } ?? "gws"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        guard (try? p.run()) != nil else { return ("", "", false) }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        let s = String(data: data, encoding: .utf8) ?? ""
        return (s, "", p.terminationStatus == 0)
    }

    private func runAt(_ bin: String, _ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return "" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(data: data, encoding: .utf8) ?? ""
    }

    private func brewRun(_ args: [String]) -> String {
        let brew = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].first {
            FileManager.default.isExecutableFile(atPath: $0)
        } ?? "brew"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: brew)
        p.arguments = args
        var env = ProcessInfo.processInfo.environment
        env["HOMEBREW_NO_AUTO_UPDATE"] = "1"
        p.environment = env
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return "" }
        p.waitUntilExit()
        return String(data: pipe.fileHandleForReading.readDataToEndOfFile(),
                      encoding: .utf8) ?? ""
    }

    public func extensionsInfoJSON() -> String {
        var packages: [String] = []
        var versions: [String: String] = [:]
        if let data = try? Data(contentsOf: agentDirURL.appendingPathComponent("settings.json")),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            packages = (obj["packages"] as? [String]) ?? []
            if let chlog = obj["extensionChangelogVersions"] as? [String: String] {
                // Keys are JSON like {"source":"npm:x","scope":"user"}.
                for (k, v) in chlog {
                    if let d = k.data(using: .utf8),
                       let m = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
                       let src = m["source"] as? String {
                        versions[src] = v
                    }
                }
            }
        }
        // Real installed versions win over the changelog fallback: read the
        // package.json of whatever is on disk (npm/ or git/ trees).
        for src in packages {
            let dir: URL
            if src.hasPrefix("npm:") {
                dir = agentDirURL.appendingPathComponent(
                    "npm/node_modules/" + src.dropFirst(4))
            } else if src.hasPrefix("git:") {
                dir = agentDirURL.appendingPathComponent("git/" + src.dropFirst(4))
            } else { continue }
            let pj = dir.appendingPathComponent("package.json")
            if let d = try? Data(contentsOf: pj),
               let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
               let v = o["version"] as? String {
                versions[src] = v
            }
        }
        var dirs: [String] = []
        let ext = agentDirURL.appendingPathComponent("extensions")
        if let items = try? FileManager.default.contentsOfDirectory(atPath: ext.path) {
            dirs = items.sorted()
        }
        guard let raw = try? JSONSerialization.data(withJSONObject: [
            "packages": packages, "versions": versions, "dirs": dirs,
        ]) else { return "{}" }
        return String(data: raw, encoding: .utf8) ?? "{}"
    }

    public func start(freshSession: Bool = false) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        // Login shell: picks up the user's PATH (nvm/homebrew node etc.).
        p.arguments = ["-l", "-c", "exec \"\(piPath)\" --mode rpc --continue"
            // One session store for the whole system: sessions are grouped by
            // working directory by default, which would fragment the history.
            , "--session-dir", FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".pi/agent/sessions").path]
        p.currentDirectoryURL = cwdURL
        // A working folder that doesn't exist (fresh machine, deleted
        // ~/projects) makes posix_spawn fail — pi never starts, and every
        // later stdin write hits a dead pipe. Create it on demand.
        try? FileManager.default.createDirectory(at: cwdURL,
                                                withIntermediateDirectories: true)
        // A GUI-launched app gets launchd's minimal PATH, so a pi installed
        // via npm (a `#!/usr/bin/env node` script) can't find node and exits
        // before its first read. Prepend the usual node/homebrew locations,
        // the pi installer's bin dir, and the standalone node's prefix (npm
        // installs gws/npx there on machines without brew); the login shell
        // still layers the user's own PATH on top.
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extraPath = home + "/.pi/agent/node/bin:"
            + "/opt/homebrew/bin:/usr/local/bin:"
            + home + "/.pi/agent/bin"
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = (env["PATH"].map { extraPath + ":" + $0 }) ?? extraPath
        // Once pi-calm has seeded Google credentials via the gw broker, gws
        // reads them from the file instead of an empty keyring on fresh
        // machines. The file only exists after a gw-approved sign-in.
        let gwCreds = home + "/.config/gws/pi-calm-credentials.json"
        if FileManager.default.fileExists(atPath: gwCreds) {
            env["GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE"] = gwCreds
        }
        p.environment = env

        let out = Pipe(), err = Pipe(), inPipe = Pipe()
        p.standardInput = inPipe
        p.standardOutput = out
        p.standardError = err
        // The Pipe's write end — NOT p.standardInput as? FileHandle, which
        // comes back nil and silently swallowed every command.
        stdin = inPipe.fileHandleForWriting

        out.fileHandleForReading.readabilityHandler = { [weak self] fh in
            guard let self else { return }
            self.queue.async { [weak self] in self?.consume(fh) }
        }
        err.fileHandleForReading.readabilityHandler = { fh in
            let s = fh.availableData
            if !s.isEmpty { FileHandle.standardError.write(s) }
        }
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.restarting else { return }
                self.onLine?("{\"type\":\"pi_exit\"}")
            }
        }
        do { try p.run() } catch {
            onLine?("{\"type\":\"pi_error\",\"error\":\"\(error.localizedDescription)\"}")
            return
        }
        process = p
        // Ask for the model list as soon as pi is up.
        send("{\"id\":\"models\",\"type\":\"get_available_models\"}\n")
        send("{\"id\":\"state\",\"type\":\"get_state\"}\n")
        if freshSession { send("{\"type\":\"new_session\"}\n") }
    }

    // Move the session to another folder: kill pi, relaunch it there.
    // Old handlers are detached first — a dying pipe's readabilityHandler
    // racing the restart overflowed a refcount and aborted the app.
    public func restart(in url: URL, freshSession: Bool = true) {
        cwdURL = url
        restarting = true
        if let p = process {
            p.terminationHandler = nil
            (p.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
            (p.standardError as? Pipe)?.fileHandleForReading.readabilityHandler = nil
            p.terminate()
        }
        process = nil
        stdin = nil
        buffer = Data()
        start(freshSession: freshSession)
        restarting = false
    }

    public func send(_ line: String) {
        guard let data = line.data(using: .utf8) else { return }
        if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
            debugLog("⇒ " + line)
        }
        guard let stdin else { return }
        // The child can die before or between writes — a `pi` that fails at
        // startup exits before its first read, and the write end of its stdin
        // pipe goes dead with it. FileHandle.write(_:) raises an ObjC
        // exception on a closed pipe (and the underlying write() raises
        // SIGPIPE); either one aborts the app. The throwing variant reports
        // EPIPE instead, so surface the failure to the UI and stay alive.
        guard process?.isRunning ?? false else {
            onLine?("{\"type\":\"pi_error\",\"error\":\"pi exited unexpectedly\"}")
            return
        }
        do {
            try stdin.write(contentsOf: data)
        } catch {
            if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
                debugLog("send failed: \(error.localizedDescription)")
            }
            onLine?("{\"type\":\"pi_error\",\"error\":\"pi exited unexpectedly\"}")
        }
    }

    private func consume(_ fh: FileHandle) {
        buffer.append(fh.availableData)
        let (lines, rest) = splitJsonLines(buffer)
        buffer = rest
        for lineData in lines {
            guard let line = String(data: lineData, encoding: .utf8)?
                .trimmingCharacters(in: .whitespaces), !line.isEmpty else { continue }
            if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
                debugLog("⇐ " + line)
            }
            inspect(line)
            onLine?(line)
        }
    }

    // Cache model list + current model for the settings UI. Internal for tests.
    public func inspect(_ line: String) {
        guard let d = line.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              obj["type"] as? String == "response", obj["success"] as? Bool == true,
              let id = obj["id"] as? String else { return }
        // Any get_available_models response refreshes the cache — the startup
        // query uses id "models", but the Reload button's query has its own id.
        let isModels = id == "models"
            || (obj["command"] as? String) == "get_available_models"
        if isModels, let data = obj["data"] as? [String: Any], data["models"] != nil,
           let raw = try? JSONSerialization.data(withJSONObject: data["models"]!) {
            modelsJSON = String(data: raw, encoding: .utf8) ?? modelsJSON
            if ProcessInfo.processInfo.environment["PICALM_DEBUG"] == "1" {
                debugLog("inspect: cached \(modelsJSON.count) bytes")
            }
            DispatchQueue.main.async { self.onLine?("{\"type\":\"models_ready\"}") }
        }
        if id == "state", let data = obj["data"] as? [String: Any],
           let model = data["model"] as? [String: Any],
           let name = model["name"] as? String ?? (model["id"] as? String) {
            currentModel = name
        }
    }
}