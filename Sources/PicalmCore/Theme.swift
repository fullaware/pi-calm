import Foundation

// Dark-first color scheme. Every color is user-tunable; persisted as JSON in
// UserDefaults. The JS side applies them as CSS custom properties.

public struct Theme {
    // Surface + text
    var bg: String
    var panel: String
    var text: String
    var textDim: String
    var accent: String
    // Chat surfaces
    var userBubble: String      // user message bubble
    var assistantBg: String     // assistant message background
    var inputBg: String         // composer box
    var inputText: String       // composer text
    var inputBorder: String     // composer border
    var toolLine: String        // tool-activity line text
    var codeBg: String          // inline/fenced code background
    var name: String = "dark"   // preset key; carried in json for the UI

    public static let dark = Theme(
        bg: "#444444", panel: "#191c22", text: "#eceef1", textDim: "#d6d6d6",
        accent: "#7aa2f7",
        userBubble: "#232a38", assistantBg: "#171a20",
        inputBg: "#323947", inputText: "#f2f4f7", inputBorder: "#74a7fe",
        toolLine: "#232323", codeBg: "#12141a")

    public static let light = Theme(
        bg: "#f6f6f4", panel: "#ffffff", text: "#23252b", textDim: "#6b7280",
        accent: "#3b6fd4",
        userBubble: "#e4e9f2", assistantBg: "#fbfbfa",
        inputBg: "#ffffff", inputText: "#23252b", inputBorder: "#d8dbe0",
        toolLine: "#9aa0aa", codeBg: "#eef0f3", name: "light")

    public static let defaults: [String: Theme] = ["dark": .dark, "light": .light]

    // Tunable slots exposed in the settings color grid, in display order.
    public static let slots: [(key: String, label: String)] = [
        ("bg", "Background"), ("panel", "Panels"), ("text", "Text"),
        ("textDim", "Dim text"), ("accent", "Accent"),
        ("userBubble", "Your messages"), ("assistantBg", "Pi's messages"),
        ("inputBg", "Input box"), ("inputText", "Input text"),
        ("inputBorder", "Input border"), ("toolLine", "Tool lines"),
        ("codeBg", "Code blocks"),
    ]

    public func value(for key: String) -> String {
        switch key {
        case "bg": return bg
        case "panel": return panel
        case "text": return text
        case "textDim": return textDim
        case "accent": return accent
        case "userBubble": return userBubble
        case "assistantBg": return assistantBg
        case "inputBg": return inputBg
        case "inputText": return inputText
        case "inputBorder": return inputBorder
        case "toolLine": return toolLine
        case "codeBg": return codeBg
        default: return ""
        }
    }

    public func setting(key: String, _ v: String) -> Theme {
        var t = self
        switch key {
        case "bg": t.bg = v
        case "panel": t.panel = v
        case "text": t.text = v
        case "textDim": t.textDim = v
        case "accent": t.accent = v
        case "userBubble": t.userBubble = v
        case "assistantBg": t.assistantBg = v
        case "inputBg": t.inputBg = v
        case "inputText": t.inputText = v
        case "inputBorder": t.inputBorder = v
        case "toolLine": t.toolLine = v
        case "codeBg": t.codeBg = v
        default: break
        }
        return t
    }

    public var json: String {
        var dict: [String: String] = [:]
        for s in Theme.slots { dict[s.key] = value(for: s.key) }
        dict["name"] = name
        guard let d = try? JSONSerialization.data(withJSONObject: dict),
              let s = String(data: d, encoding: .utf8) else { return "{}" }
        return s
    }

    // Load: base preset ("dark"/"light") plus per-key overrides from
    // UserDefaults keys "color.<key>".
    public static func load() -> Theme {
        let base = UserDefaults.standard.string(forKey: "theme") == "light" ? light : dark
        var t = base
        let defaults = UserDefaults.standard
        for s in slots {
            if let v = defaults.string(forKey: "color." + s.key), !v.isEmpty {
                t = t.setting(key: s.key, v)
            }
        }
        return t
    }

    public static func save(name: String) {
        UserDefaults.standard.set(name, forKey: "theme")
    }

    public static func saveColor(key: String, value: String) {
        UserDefaults.standard.set(value, forKey: "color." + key)
    }
}