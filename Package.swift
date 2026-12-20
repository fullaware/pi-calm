// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "pi-calm",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "pi-calm", path: "Sources/pi-calm",
                          resources: [.process("Web")])
    ]
)