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
          echo "  caller pid=$PPID: $(ps -o command= -p $PPID 2>/dev/null)"
        } >> "$HOME/.pi/agent/git-canary.log" 2>/dev/null
        exit 0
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