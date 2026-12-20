// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "pi-calm",
    platforms: [.macOS(.v13)],
    targets: [
        // Pure logic — unit-tested by PicalmCoreTests.
        .target(name: "PicalmCore", path: "Sources/PicalmCore"),
        // The AppKit/WebKit shell — thin glue around PicalmCore.
        .executableTarget(name: "pi-calm", dependencies: ["PicalmCore"],
                          path: "Sources/pi-calm",
                          resources: [.process("Web")]),
        .testTarget(name: "PicalmCoreTests", dependencies: ["PicalmCore"],
                    path: "Tests/PicalmCoreTests"),
    ]
)