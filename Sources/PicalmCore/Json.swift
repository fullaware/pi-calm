import Foundation

// Minimal JSON string escaping for values pushed from Swift into JS.
// Must round-trip: jsString(s) unescaped by JSONSerialization == s.
public func jsString(_ s: String) -> String {
    var out = "\""
    for c in s {
        switch c {
        case "\"": out.append("\\\"")
        case "\\": out.append("\\\\")
        case "\n": out.append("\\n")
        case "\r": out.append("\\r")
        case "\t": out.append("\\t")
        default: out.append(c)
        }
    }
    return out + "\""
}

// Split JSONL on LF only: U+2028/2029 are valid inside JSON strings, so
// readline-style splitting would corrupt pi's output. Pure: returns complete
// lines plus the leftover buffer.
public func splitJsonLines(_ buffer: Data) -> (lines: [Data], rest: Data) {
    var lines: [Data] = []
    var buf = buffer
    while let nl = buf.firstIndex(of: 0x0A) {
        lines.append(Data(buf[buf.startIndex..<nl]))
        buf = Data(buf[buf.index(after: nl)...])
    }
    return (lines, buf)
}