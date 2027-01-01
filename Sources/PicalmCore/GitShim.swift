import Foundation

/// A logging git stub placed first on the PATH of every process pi-calm
/// spawns. On a Mac without Command Line Tools, every exec of the real
/// /usr/bin/git pops an unanswerable GUI dialog; nothing in pi-calm needs
/// git, so absorbing the call both protects the user and records the
/// caller in ~/.pi/agent/git-canary.log (diagnostics: who asked for git).
public enum GitShim {
    public static func ensure() -> String {
        let dir = NSHomeDirectory() + "/.pi/agent/shim"
        try? FileManager.default.createDirectory(
            atPath: dir, withIntermediateDirectories: true)
        let script = """
        #!/bin/sh
        { echo "[$(date -u +%FT%TZ)] git $*"
          pid=$PPID; i=0
          while [ "$i" -lt 6 ] && [ "$pid" -gt 1 ]; do
            echo "  ancestor[$i] pid=$pid: $(ps -o command= -p $pid 2>/dev/null)"
            pid=$(ps -o ppid= -p $pid 2>/dev/null | tr -d ' ')
            i=$((i+1))
          done
        } >> "$HOME/.pi/agent/git-canary.log" 2>/dev/null
        # Non-zero = the honest "no git here" signal: pi's startup probe
        # (rev-parse --show-toplevel) then takes its no-repo fallback, the
        # same path as a user cancelling the macOS developer-tools dialog.
        exit 1
        """
        let gitPath = dir + "/git"
        if (try? String(contentsOfFile: gitPath)) != script {
            try? script.write(toFile: gitPath, atomically: true,
                              encoding: .utf8)
            try? FileManager.default.setAttributes(
                [.posixPermissions: 0o755], ofItemAtPath: gitPath)
        }
        return dir
    }
}