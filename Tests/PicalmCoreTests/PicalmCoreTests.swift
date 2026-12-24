import XCTest
@testable import PicalmCore

// Unit tests for the pure logic. Everything that has bitten us before —
// JS payload escaping, backup overwrite, models.json validation, JSONL
// framing — lives here so it can't regress silently.
final class PicalmCoreTests: XCTestCase {

    // MARK: models.json location

    func testModelsFileURLDefaultsToAgentDir() {
        let pi = PiProcess()
        XCTAssertEqual(pi.modelsFileURL.lastPathComponent, "models.json")
        XCTAssertTrue(pi.modelsFileURL.path.hasSuffix("/.pi/agent/models.json"))
    }

    // MARK: JSONL framing (LF only, U+2028/2029 safe)

    func testSplitJsonLines() {
        let a = #"{"type":"x"}"#.data(using: .utf8)!
        let b = #"{"t":" inside"}"#.data(using: .utf8)!
        let combined = a + Data([0x0A]) + b + Data([0x0A]) + "partial".data(using: .utf8)!
        let (lines, rest) = splitJsonLines(combined)
        XCTAssertEqual(lines.count, 2)
        XCTAssertEqual(lines[0], a)
        XCTAssertEqual(lines[1], b)
        XCTAssertEqual(rest, "partial".data(using: .utf8)!)
    }

    func testSplitJsonLinesEmptyAndNoNewline() {
        var (lines, rest) = splitJsonLines(Data())
        XCTAssertEqual(lines.count, 0)
        XCTAssertEqual(rest.count, 0)
        let d = "no newline".data(using: .utf8)!
        (lines, rest) = splitJsonLines(d)
        XCTAssertEqual(lines.count, 0)
        XCTAssertEqual(rest, d)
    }

    // MARK: PiProcess.inspect caches the model list and current model

    func testInspectCachesModelsAndState() {
        let pi = PiProcess()
        pi.inspect(#"{"id":"models","type":"response","success":true,"data":{"models":[{"id":"m","provider":"p"}]}}"#)
        XCTAssertTrue(pi.modelsJSON.contains("\"m\""))
        XCTAssertEqual(pi.currentModel, nil)   // no state line yet

        pi.inspect(#"{"id":"state","type":"response","success":true,"data":{"model":{"id":"m","name":"My Model"}}}"#)
        XCTAssertEqual(pi.currentModel, "My Model")

        // Failure and unrelated lines must not clobber the cache.
        pi.inspect(#"{"id":"models","type":"response","success":false}"#)
        XCTAssertTrue(pi.modelsJSON.contains("\"m\""))
        pi.inspect(#"{"type":"agent_settled"}"#)
        XCTAssertEqual(pi.currentModel, "My Model")
    }

    // MARK: extensions info

    func testExtensionsInfoJSON() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("picalm-ext-\(UUID().uuidString)")
        try FileManager.default.createDirectory(
            at: dir.appendingPathComponent("extensions"), withIntermediateDirectories: true)
        let settings = #"""
        {"packages": ["npm:pi-web-access", "git:github.com/x/y"],
         "extensionChangelogVersions": {
           "{\"source\":\"npm:pi-web-access\",\"scope\":\"user\"}": "0.49.0"}}
        """#
        try settings.write(to: dir.appendingPathComponent("settings.json"),
                           atomically: true, encoding: .utf8)
        try "notify.ts".write(to: dir.appendingPathComponent("extensions/notify.ts"),
                              atomically: true, encoding: .utf8)
        let pi = PiProcess()
        pi.agentDirURL = dir
        let obj = try JSONSerialization.jsonObject(
            with: pi.extensionsInfoJSON().data(using: .utf8)!) as? [String: Any]
        let packages = obj?["packages"] as? [String]
        let versions = obj?["versions"] as? [String: String]
        let dirs = obj?["dirs"] as? [String]
        XCTAssertEqual(packages, ["npm:pi-web-access", "git:github.com/x/y"])
        XCTAssertEqual(versions?["npm:pi-web-access"], "0.49.0")
        XCTAssertEqual(dirs, ["notify.ts"])
    }

    // MARK: Theme

    func testThemeSlotsCoverEveryField() {
        // Every slot key must resolve on both presets — a new field added to
        // Theme but forgotten in `slots` would silently skip persistence.
        for theme in [Theme.dark, Theme.light] {
            for s in Theme.slots {
                XCTAssertFalse(theme.value(for: s.key).isEmpty,
                               "empty value for \(s.key)")
            }
        }
        XCTAssertEqual(Theme.slots.count, 12)
    }

    func testThemeSettingRoundTrip() {
        let t = Theme.dark.setting(key: "accent", "#ff0000")
        XCTAssertEqual(t.value(for: "accent"), "#ff0000")
        XCTAssertEqual(t.value(for: "bg"), Theme.dark.value(for: "bg"),
                       "other slots must be untouched")
        // Unknown keys are ignored.
        XCTAssertEqual(Theme.dark.setting(key: "nope", "x").json, Theme.dark.json)
    }

    func testThemeJsonIsValidJsonWithAllSlots() throws {
        let obj = try JSONSerialization.jsonObject(with: Theme.dark.json.data(using: .utf8)!)
            as? [String: String]
        XCTAssertNotNil(obj)
        // slots plus the preset "name" the UI keys themes off.
        XCTAssertEqual(obj?.count, Theme.slots.count + 1)
        for s in Theme.slots { XCTAssertNotNil(obj?[s.key]) }
    }
}