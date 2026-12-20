import Foundation

// Dark-first color scheme. Persisted as JSON in UserDefaults; the JS side
// applies it as CSS custom properties.
struct Theme {
    var name: String
    var bg: String
    var panel: String
    var text: String
    var textDim: String
    var accent: String
    var userBubble: String

    static let dark = Theme(name: "dark", bg: "#16181d", panel: "#1e2128", text: "#e8eaed",
                            textDim: "#9aa0aa", accent: "#7aa2f7", userBubble: "#2a3140")
    static let light = Theme(name: "light", bg: "#f6f6f4", panel: "#ffffff", text: "#23252b",
                             textDim: "#6b7280", accent: "#3b6fd4", userBubble: "#e4e9f2")

    static let defaults: [String: Theme] = ["dark": .dark, "light": .light]

    var json: String {
        let dict: [String: String] = ["name": name, "bg": bg, "panel": panel, "text": text,
                                      "text-dim": textDim, "accent": accent,
                                      "user-bubble": userBubble]
        guard let d = try? JSONSerialization.data(withJSONObject: dict),
              let s = String(data: d, encoding: .utf8) else { return "{}" }
        return s
    }

    static func load() -> Theme {
        if let s = UserDefaults.standard.string(forKey: "theme"),
           s == "light" { return .light }
        return .dark
    }

    static func save(_ name: String) {
        UserDefaults.standard.set(name, forKey: "theme")
    }
}