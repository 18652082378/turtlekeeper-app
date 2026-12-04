import Capacitor
import UIKit
import WebKit

// UIKit owns touch arbitration. A DOM pointer listener alone cannot preempt
// WKWebView's decelerating UIScrollView, which used to consume the first swipe.
@objc(TurtleEdgeBackPlugin)
public class TurtleEdgeBackPlugin: CAPPlugin, CAPBridgedPlugin, UIGestureRecognizerDelegate {
    public let identifier = "TurtleEdgeBackPlugin"
    public let jsName = "TurtleEdgeBack"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private var edgePan: UIScreenEdgePanGestureRecognizer?
    private var enabled = false
    private var generation = 0
    private var excludedRegions: [CGRect] = []
    private var sequence = 0
    private var active = false
    private var origin = CGPoint.zero
    private var peakOffset: CGFloat = 0
    private var priorScrollEnabled: Bool?
    private var pendingBridgeEvents: [[String: Any]] = []
    private var bridgeEventInFlight = false
    private var pendingKeyboardFrame: [String: Any]?
    private var keyboardFrameInFlight = false

    override public func load() {
        DispatchQueue.main.async { [weak self] in self?.installRecognizer() }
        NotificationCenter.default.addObserver(self, selector: #selector(interrupt), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardFrameChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }

    private func keyboardViewportFrame(bounds: CGRect, keyboard: CGRect, duration: Double, curve: Int, startedAt: Double) -> [String: Any] {
        let overlap = bounds.intersection(keyboard)
        let docked = !overlap.isNull && keyboard.maxY >= bounds.maxY - 1 && overlap.width >= bounds.width * 0.8
        let height: Double = docked ? Double(overlap.height) : 0
        return ["height": height, "duration": duration, "curve": curve, "startedAt": startedAt]
    }

    // Share the system keyboard's end frame and animation clock. The web layer
    // owns its inner scroll areas; Capacitor must not resize the root later.
    @objc private func keyboardFrameChanged(_ notification: Notification) {
        guard let webView = bridge?.webView, let window = webView.window,
              let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let inWindow = window.convert(frame, from: window.screen.coordinateSpace)
        let keyboard = webView.convert(inWindow, from: window)
        let detail = keyboardViewportFrame(bounds: webView.bounds, keyboard: keyboard,
            duration: notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0,
            curve: notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int ?? 0,
            startedAt: Date().timeIntervalSince1970 * 1000)
        pendingKeyboardFrame = detail
        drainKeyboardFrames()
    }

    private func drainKeyboardFrames() {
        guard !keyboardFrameInFlight, let detail = pendingKeyboardFrame else { return }
        guard let webView = bridge?.webView else { pendingKeyboardFrame = nil; return }
        pendingKeyboardFrame = nil
        guard let bytes = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: bytes, encoding: .utf8) else { return }
        keyboardFrameInFlight = true
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', {detail: \(json)}));") { [weak self] _, _ in
            let resume = { [weak self] in
                guard let self = self else { return }
                self.keyboardFrameInFlight = false
                self.drainKeyboardFrames()
            }
            if Thread.isMainThread { resume() }
            else { DispatchQueue.main.async(execute: resume) }
        }
    }

    private func installRecognizer() {
        guard edgePan == nil, let webView = bridge?.webView else { return }
        let recognizer = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        recognizer.edges = .left
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = self
        recognizer.cancelsTouchesInView = true
        recognizer.delaysTouchesBegan = false
        recognizer.delaysTouchesEnded = false
        recognizer.isEnabled = false
        webView.addGestureRecognizer(recognizer)
        // Outside the edge UIKit fails this recognizer immediately; ordinary
        // vertical scrolling remains native. Inside it, back gets first refusal.
        webView.scrollView.panGestureRecognizer.require(toFail: recognizer)
        edgePan = recognizer
    }

    @objc func configure(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { call.reject("Edge back unavailable"); return }
            self.installRecognizer()
            guard let recognizer = self.edgePan else { call.reject("WebView unavailable"); return }
            let nextGeneration = call.getInt("generation") ?? 0
            // Reject an obsolete bridge call after a newer route configuration.
            if nextGeneration < self.generation { call.resolve(["enabled": self.enabled]); return }
            let nextEnabled = call.getBool("enabled") ?? false
            if self.active && (!nextEnabled || nextGeneration != self.generation) { self.interrupt() }
            self.generation = nextGeneration
            self.enabled = nextEnabled
            self.excludedRegions = (call.getArray("excludedRegions", JSObject.self) ?? []).compactMap { item in
                guard let x = item["x"] as? Double, let y = item["y"] as? Double,
                      let width = item["width"] as? Double, let height = item["height"] as? Double,
                      [x, y, width, height].allSatisfy({ $0.isFinite }), width > 0, height > 0 else { return nil }
                return CGRect(x: x, y: y, width: width, height: height)
            }
            recognizer.isEnabled = nextEnabled
            call.resolve(["enabled": nextEnabled, "generation": self.generation])
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { call.resolve(); return }
            if call.getInt("generation") == self.generation && call.getInt("sequence") == self.sequence { self.interrupt() }
            call.resolve()
        }
    }

    @objc private func interrupt() {
        if active, let recognizer = edgePan { emit("cancel", recognizer); active = false }
        restoreScrolling()
        edgePan?.isEnabled = false
        edgePan?.isEnabled = enabled
    }

    private func restoreScrolling() {
        if let prior = priorScrollEnabled { bridge?.webView?.scrollView.isScrollEnabled = prior }
        priorScrollEnabled = nil
    }

    public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard enabled, let webView = bridge?.webView, webView.bounds.width > 0, webView.bounds.height > 0,
              bridge?.viewController?.presentedViewController == nil,
              abs(webView.scrollView.zoomScale - 1) < 0.05 else { return false }
        let point = touch.location(in: webView)
        guard point.x >= 0, point.x <= 28 else { return false }
        let normalized = CGPoint(x: point.x / webView.bounds.width, y: point.y / webView.bounds.height)
        guard !excludedRegions.contains(where: { $0.contains(normalized) }) else { return false }
        // Freeze momentum on this touch, before waiting for pan recognition.
        // No additional stop tap is required, even while content is decelerating.
        let scrollView = webView.scrollView
        scrollView.setContentOffset(scrollView.contentOffset, animated: false)
        return true
    }

    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard enabled, let pan = gestureRecognizer as? UIScreenEdgePanGestureRecognizer,
              let webView = bridge?.webView else { return false }
        let translation = pan.translation(in: webView)
        let velocity = pan.velocity(in: webView)
        let direction = abs(translation.x) + abs(translation.y) > 0 ? translation : velocity
        return direction.x > 0 && abs(direction.x) > abs(direction.y)
    }

    public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === edgePan, let webView = bridge?.webView,
              let otherView = otherGestureRecognizer.view else { return false }
        return otherGestureRecognizer is UIPanGestureRecognizer && otherView.isDescendant(of: webView)
    }

    @objc private func handlePan(_ recognizer: UIScreenEdgePanGestureRecognizer) {
        guard let webView = bridge?.webView else { restoreScrolling(); return }
        switch recognizer.state {
        case .began:
            let point = recognizer.location(in: webView), translation = recognizer.translation(in: webView)
            origin = CGPoint(x: point.x - translation.x, y: point.y - translation.y)
            sequence += 1
            peakOffset = 0
            active = true
            let scrollView = webView.scrollView
            scrollView.setContentOffset(scrollView.contentOffset, animated: false)
            priorScrollEnabled = scrollView.isScrollEnabled
            scrollView.isScrollEnabled = false
            emit("begin", recognizer)
        case .changed:
            if active { emit("move", recognizer) }
        case .ended:
            if active { emit("end", recognizer); active = false }
            restoreScrolling()
        case .cancelled, .failed:
            if active { emit("cancel", recognizer); active = false }
            restoreScrolling()
        default: break
        }
    }

    private func emit(_ phase: String, _ recognizer: UIScreenEdgePanGestureRecognizer) {
        guard let webView = bridge?.webView else { return }
        let translation = recognizer.translation(in: webView), velocity = recognizer.velocity(in: webView)
        peakOffset = max(peakOffset, max(0, min(webView.bounds.width, translation.x)))
        let detail: [String: Any] = ["phase": phase, "generation": generation, "sequence": sequence,
            "startX": origin.x, "startY": origin.y, "x": origin.x + translation.x, "y": origin.y + translation.y,
            "velocityX": velocity.x, "peakOffset": peakOffset, "width": webView.bounds.width, "height": webView.bounds.height]
        enqueueBridgeEvent(detail)
    }

    private func enqueueBridgeEvent(_ detail: [String: Any]) {
        // At most one evaluation may be in flight. If WebKit is busy, retain
        // only the newest movement rather than replaying stale finger positions.
        // Begin/end/cancel remain ordered; a terminal sample includes the final
        // coordinates and can replace a movement that has not been delivered.
        if let last = pendingBridgeEvents.last,
           last["phase"] as? String == "move",
           (last["generation"] as? Int) == (detail["generation"] as? Int),
           (last["sequence"] as? Int) == (detail["sequence"] as? Int) {
            pendingBridgeEvents.removeLast()
        }
        pendingBridgeEvents.append(detail)
        drainBridgeEvents()
    }

    private func drainBridgeEvents() {
        guard !bridgeEventInFlight, !pendingBridgeEvents.isEmpty else { return }
        guard let webView = bridge?.webView else { pendingBridgeEvents.removeAll(); return }
        let detail = pendingBridgeEvents.removeFirst()
        guard let bytes = try? JSONSerialization.data(withJSONObject: detail), let json = String(data: bytes, encoding: .utf8) else {
            drainBridgeEvents()
            return
        }
        bridgeEventInFlight = true
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('turtle-native-edge-back', {detail: \(json)}));") { [weak self] _, _ in
            let resume = { [weak self] in
                guard let self = self else { return }
                self.bridgeEventInFlight = false
                self.drainBridgeEvents()
            }
            if Thread.isMainThread { resume() }
            else { DispatchQueue.main.async(execute: resume) }
        }
    }

    deinit { NotificationCenter.default.removeObserver(self) }
}
