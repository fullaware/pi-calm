import Foundation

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