import XCTest

// Run only against a fresh simulator with the API redirected to .invalid.
// This is a native smoke check, not a claim about smoothness on all devices.
final class SceneStartupUITests: XCTestCase {
    func testSceneRendersKeyboardAndReturnsFromBackground() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.turtlekeeper.app")
        app.launch()
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Scene must render the Capacitor WebView")
        let skip = app.buttons["跳过"].firstMatch
        if skip.waitForExistence(timeout: 3) && skip.isHittable { skip.tap() }
        let notes = app.buttons["我知道了"].firstMatch
        if notes.waitForExistence(timeout: 8) && notes.isHittable { notes.tap() }
        let search = app.webViews.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 15), "Dashboard search must render")
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8), "Scene-owned window must open the native keyboard")
        search.typeText("scene-smoke")
        XCTAssertTrue((search.value as? String)?.contains("scene-smoke") == true)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 8))
        app.activate()
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        XCTAssertTrue((search.value as? String)?.contains("scene-smoke") == true, "Foreground return must retain the current unsaved input")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20), "Repeated cold launch must render")
    }
}
