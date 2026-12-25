import AppKit
import Darwin
import PicalmCore

// Writing to a child's stdin after that child has exited raises SIGPIPE, whose
// default action terminates the process. Ignoring it makes the write fail with
// EPIPE instead, so a dead `pi` child becomes a handled error rather than the
// app silently disappearing a moment after launch.
signal(SIGPIPE, SIG_IGN)

let app = NSApplication.shared
let controller = AppDelegate()
app.delegate = controller
app.run()