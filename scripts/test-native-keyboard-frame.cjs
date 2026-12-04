'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'ios/App/App/TurtleEdgeBackPlugin.swift'), 'utf8');
const start = source.indexOf('    private func keyboardViewportFrame(');
const end = source.indexOf('\n    // Share the system keyboard', start);
assert(start >= 0 && end > start, 'Native keyboard geometry implementation missing');
const drainStart = source.indexOf('    private func drainKeyboardFrames()');
const drainEnd = source.indexOf('\n    private func installRecognizer()', drainStart);
assert(drainStart >= 0 && drainEnd > drainStart, 'Native keyboard bridge queue missing');
const harness = `import Foundation
import CoreGraphics
final class FakeWebView {
    var scripts: [String] = []
    var completions: [(Any?, Error?) -> Void] = []
    func evaluateJavaScript(_ script: String, completionHandler: @escaping (Any?, Error?) -> Void) {
        scripts.append(script); completions.append(completionHandler)
        precondition(completions.count == 1, "Only one keyboard bridge evaluation may be outstanding")
    }
    func complete(_ error: Error? = nil) { completions.removeFirst()(nil, error) }
    func height() -> Double {
        let script = scripts.last!
        let start = script.range(of: "{detail: ")!.upperBound
        let end = script.range(of: "}));", options: .backwards)!.lowerBound
        return (try! JSONSerialization.jsonObject(with: Data(script[start..<end].utf8)) as! [String: Any])["height"] as! Double
    }
}
final class FakeBridge { var webView: FakeWebView? = FakeWebView() }
final class KeyboardGeometry {
    var bridge: FakeBridge? = FakeBridge()
    private var pendingKeyboardFrame: [String: Any]?
    private var keyboardFrameInFlight = false
${source.slice(start, end)}
${source.slice(drainStart, drainEnd)}
    func frame(_ keyboard: CGRect, bounds: CGRect = CGRect(x: 0, y: 0, width: 390, height: 844)) -> [String: Any] {
        return keyboardViewportFrame(bounds: bounds, keyboard: keyboard, duration: 0.25, curve: 7, startedAt: 123456)
    }
    func send(_ height: Double) { pendingKeyboardFrame = ["height": height]; drainKeyboardFrames() }
    var pending: Bool { pendingKeyboardFrame != nil }
}
let geometry = KeyboardGeometry()
let open = geometry.frame(CGRect(x: 0, y: 450, width: 390, height: 394))
precondition(open["height"] as? Double == 394, "Docked keyboard must report actual web-view overlap")
precondition(open["duration"] as? Double == 0.25 && open["curve"] as? Int == 7, "Preserve native animation clock")
precondition(open["startedAt"] as? Double == 123456, "Preserve event time for bridge-latency correction")
precondition(geometry.frame(CGRect(x: 0, y: 844, width: 390, height: 394))["height"] as? Double == 0, "Dismissed keyboard must release content space")
precondition(geometry.frame(CGRect(x: 20, y: 200, width: 280, height: 200))["height"] as? Double == 0, "Floating keyboard must not shrink the entire page")
precondition(geometry.frame(CGRect(x: 20, y: 700, width: 200, height: 144))["height"] as? Double == 0, "Narrow floating keyboard is not a full-width obstruction")
precondition(geometry.frame(CGRect(x: 0, y: 260, width: 844, height: 130), bounds: CGRect(x: 0, y: 0, width: 844, height: 390))["height"] as? Double == 130, "Landscape overlap must use converted bounds")
let web = geometry.bridge!.webView!
geometry.send(1)
for height in 2...500 { geometry.send(Double(height)) }
precondition(web.scripts.count == 1 && geometry.pending, "Stalled WebKit must not queue obsolete keyboard frames")
web.complete()
precondition(web.height() == 500 && !geometry.pending, "Deliver latest keyboard position after a stall")
web.complete(NSError(domain: "test", code: 1))
geometry.send(0)
precondition(web.height() == 0, "An evaluation error must not block keyboard dismissal")
web.complete()
geometry.bridge!.webView = nil
geometry.send(20)
precondition(!geometry.pending, "Missing web view cannot retain obsolete keyboard frames")
print("PASS: actual Swift keyboard geometry covers docked, hidden, floating, landscape and native animation metadata.")
`;
const file = path.join(root, 'output', 'native-keyboard-frame.swift');
fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, harness);
if (process.platform !== 'darwin' && !process.env.SWIFT_EXECUTABLE) {
  console.log('GENERATED: native keyboard geometry harness; macOS CI is required to execute Swift.');
} else {
  const result = spawnSync(process.env.SWIFT_EXECUTABLE || 'swift', [file], { encoding: 'utf8', timeout: 60000 });
  process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Native keyboard geometry regression failed');
}
