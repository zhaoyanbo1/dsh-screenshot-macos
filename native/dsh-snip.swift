// dsh-snip — 为 dsh-screenshot-macos 插件服务的原生框选截屏器（ScreenCaptureKit + AppKit）。
//
// 子命令：
//   capture --mode hide|keep --out <png> --pid <pid> [--timeout-ms ms]
//   freeze  --out <png>
//   crop    --out <png> --rect x,y,w,h [--scale 2]
//   version
//
// 约定：最后一行 stdout 一定是单行 JSON。中途的事件行（host-hidden / overlays-ready）也是 JSON。
// 退出码：0 成功 / 2 取消 / 3 失败 / 64 参数错误。

import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

let toolVersion = "1.0.0"

enum CaptureMode: String {
    case hide
    case keep
}

struct SnipFailure: Error {
    let reason: String
    let message: String

    init(_ reason: String, _ message: String) {
        self.reason = reason
        self.message = message
    }

    init(_ message: String) {
        self.reason = "failed"
        self.message = message
    }

    var text: String {
        message.isEmpty ? reason : message
    }
}

// MARK: - 输出

func emitJSON(_ payload: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(payload),
          let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else {
        return
    }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
}

/// 框选结束后是否需要把焦点还给宿主 app。
var refocusHostOnExit = false

/// 截完图把焦点还给宿主 app，用户可以直接继续打字。
func refocusHost() {
    for bundleID in ["com.deepseek.dsh", "com.deepseek.harness", "com.deepseek.desktop"] {
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) where app.isActive == false {
            _ = app.activate(options: [.activateAllWindows])
        }
    }
    Thread.sleep(forTimeInterval: 0.06)
}

func finish(_ payload: [String: Any], code: Int32) -> Never {
    if refocusHostOnExit {
        refocusHostOnExit = false
        refocusHost()
    }
    emitJSON(payload)
    fflush(stdout)
    exit(code)
}

func usageAndExit() -> Never {
    let text = "usage: dsh-snip <capture|freeze|crop|version> [options]\n"
    FileHandle.standardError.write(Data(text.utf8))
    finish(["ok": false, "reason": "usage", "message": "unexpected or missing arguments"], code: 64)
}

func argumentValue(_ name: String, _ args: [String]) -> String? {
    guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
    return args[index + 1]
}

func argumentInt(_ name: String, _ args: [String]) -> Int? {
    argumentValue(name, args).flatMap { Int($0) }
}

// MARK: - 屏幕抓取

func mainDisplayID() -> CGDirectDisplayID {
    CGMainDisplayID()
}

func screenNumber(_ screen: NSScreen) -> CGDirectDisplayID? {
    guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else {
        return nil
    }
    return CGDirectDisplayID(truncating: number)
}

final class AsyncResultBox<T> {
    private let lock = NSLock()
    private var stored: Result<T, Error>?

    func store(_ value: Result<T, Error>) {
        lock.lock()
        stored = value
        lock.unlock()
    }

    func load() -> Result<T, Error>? {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
}

/// 把 async 调用压成同步调用，供非 async 的 CLI 流程使用。
func awaitBlocking<T>(timeout: TimeInterval, _ operation: @escaping () async throws -> T) throws -> T {
    let box = AsyncResultBox<T>()
    let semaphore = DispatchSemaphore(value: 0)
    Task.detached(priority: .userInitiated) {
        do {
            box.store(.success(try await operation()))
        } catch {
            box.store(.failure(error))
        }
        semaphore.signal()
    }
    if semaphore.wait(timeout: .now() + timeout) == .timedOut {
        throw SnipFailure("timeout", "屏幕抓取超时（ScreenCaptureKit 无响应）")
    }
    guard let result = box.load() else {
        throw SnipFailure("capture", "屏幕抓取没有返回结果")
    }
    return try result.get()
}

func loadShareableContent() throws -> SCShareableContent {
    if CGPreflightScreenCaptureAccess() == false {
        throw SnipFailure("permission", "系统没有授予「屏幕录制」权限，请在系统设置 -> 隐私与安全性 -> 屏幕与系统音频录制 中允许 DeepSeek Harness。")
    }
    do {
        return try awaitBlocking(timeout: 15) {
            try await SCShareableContent.current
        }
    } catch let failure as SnipFailure {
        throw failure
    } catch {
        throw SnipFailure("capture", "读取屏幕内容失败：\(error.localizedDescription)")
    }
}

var shareableContentCache: SCShareableContent?

func shareableContentCached() throws -> SCShareableContent {
    if let shareableContentCache {
        return shareableContentCache
    }
    let content = try loadShareableContent()
    shareableContentCache = content
    return content
}

func captureDisplay(_ display: SCDisplay, excluding: [SCWindow]) throws -> CGImage {
    let filter = SCContentFilter(display: display, excludingWindows: excluding)
    var image: CGImage?
    var failure: Error?
    let semaphore = DispatchSemaphore(value: 0)
    func legacyCapture() {
        let configuration = SCStreamConfiguration()
        configuration.width = display.width
        configuration.height = display.height
        configuration.showsCursor = false
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { result, error in
            image = result
            failure = error
            semaphore.signal()
        }
    }
    if #available(macOS 14.0, *) {
        // macOS 26 的 SCScreenshotConfiguration/SCScreenshotManager.captureScreenshot 只在
        // Xcode 26（Swift 6.2）及更新的 SDK 里存在；用 #if compiler 让旧工具链继续走
        // SCStreamConfiguration 分支，否则会在编译期就找不到符号。
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            let configuration = SCScreenshotConfiguration()
            configuration.width = display.width
            configuration.height = display.height
            configuration.showsCursor = false
            SCScreenshotManager.captureScreenshot(contentFilter: filter, configuration: configuration) { output, error in
                image = output?.sdrImage
                failure = error
                semaphore.signal()
            }
        } else {
            legacyCapture()
        }
        #else
        legacyCapture()
        #endif
    } else {
        throw SnipFailure("unsupported", "需要 macOS 14 或更高版本")
    }
    if semaphore.wait(timeout: .now() + 20) == .timedOut {
        throw SnipFailure("timeout", "抓取显示器画面超时")
    }
    if let failure {
        throw SnipFailure("capture", "抓取显示器画面失败：\(failure.localizedDescription)")
    }
    guard let image else {
        throw SnipFailure("capture", "抓取显示器返回了空画面")
    }
    return image
}


struct DisplayShot {
    let displayID: CGDirectDisplayID
    let image: CGImage
    let scale: CGFloat
    let frame: CGRect
}

func captureDisplays() throws -> [DisplayShot] {
    let content = try shareableContentCached()
    var shots: [DisplayShot] = []
    var failures: [String] = []
    for display in content.displays {
        do {
            let image = try captureDisplay(display, excluding: [])
            let screen = NSScreen.screens.first(where: { screenNumber($0) == display.displayID })
            let shot = DisplayShot(
                displayID: display.displayID,
                image: image,
                scale: screen?.backingScaleFactor ?? 1,
                frame: screen?.frame ?? display.frame
            )
            shots.append(shot)
        } catch {
            failures.append((error as? SnipFailure)?.text ?? error.localizedDescription)
        }
    }
    if shots.isEmpty {
        throw SnipFailure("capture", failures.first ?? "没有可用的显示器画面")
    }
    return shots
}

func mainShot(_ shots: [DisplayShot]) -> DisplayShot {
    shots.first(where: { $0.displayID == mainDisplayID() }) ?? shots[0]
}

func writePNG(_ image: CGImage, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw SnipFailure("write", "无法创建图片写入器")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw SnipFailure("write", "写入 PNG 失败：\(url.path)")
    }
}

func cropImage(_ image: CGImage, rectInPoints: CGRect, scale: CGFloat) throws -> (CGImage, CGRect) {
    let effective = scale > 0 ? scale : 1
    let pixelRect = CGRect(
        x: rectInPoints.origin.x * effective,
        y: rectInPoints.origin.y * effective,
        width: rectInPoints.size.width * effective,
        height: rectInPoints.size.height * effective
    ).integral
    let canvas = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let clamped = pixelRect.intersection(canvas)
    guard clamped.width >= 1, clamped.height >= 1 else {
        throw SnipFailure("rect", "选区太小，无法截图")
    }
    guard let cropped = image.cropping(to: clamped) else {
        throw SnipFailure("crop", "裁剪画面失败")
    }
    return (cropped, clamped)
}

func rectPayload(_ rect: CGRect) -> [String: Any] {
    [
        "x": Double(rect.origin.x),
        "y": Double(rect.origin.y),
        "rectWidth": Double(rect.width),
        "rectHeight": Double(rect.height),
    ]
}

// MARK: - “隐藏当前窗口”的抓屏

typealias CGWindowListCreateImageFn = @convention(c) (CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption) -> Unmanaged<CGImage>?

/// 宿主 app 的候选 pid：优先用调用方给的 pid，找不到窗口时再按 bundle id 兜底。
func hostCandidatePIDs(_ preferred: pid_t) -> [pid_t] {
    var pids: [pid_t] = []
    if preferred > 0 { pids.append(preferred) }
    for bundleID in ["com.deepseek.dsh", "com.deepseek.harness", "com.deepseek.desktop"] {
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) {
            if !pids.contains(app.processIdentifier) { pids.append(app.processIdentifier) }
        }
    }
    return pids
}

/// 目标 app 最前面的普通窗口（layer 0、面积最大）。
func hostWindowID(for pid: pid_t) -> CGWindowID? {
    guard let raw = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    let candidates = Set(hostCandidatePIDs(pid))
    var best: (id: CGWindowID, area: Double)?
    for info in raw {
        guard let owner = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, candidates.contains(owner) else { continue }
        guard let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue, layer == 0 else { continue }
        let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
        if alpha < 0.4 { continue }
        guard let number = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { continue }
        guard let bounds = info[kCGWindowBounds as String] as? [String: Any],
              let width = (bounds["Width"] as? NSNumber)?.doubleValue,
              let height = (bounds["Height"] as? NSNumber)?.doubleValue,
              width >= 80, height >= 80 else { continue }
        let area = width * height
        if best == nil || area > best!.area {
            best = (CGWindowID(number), area)
        }
    }
    return best?.id
}

func loadBelowWindowFunction() -> CGWindowListCreateImageFn? {
    guard let handle = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY) else { return nil }
    guard let pointer = dlsym(handle, "CGWindowListCreateImage") else { return nil }
    return unsafeBitCast(pointer, to: CGWindowListCreateImageFn.self)
}

/// 抓取“该窗口之下的屏幕内容”：等价于截图时先把这个窗口藏起来，
/// 但完全不动窗口的可见性，因此没有淡出动画、也不会把窗口留在隐藏状态。
func captureDisplaysBelowWindow(_ windowID: CGWindowID) throws -> [DisplayShot] {
    guard let function = loadBelowWindowFunction() else {
        throw SnipFailure("hide-unsupported", "当前系统不支持窗口下方截图")
    }
    let mainFrame = NSScreen.screens.first?.frame ?? CGRect(x: 0, y: 0, width: 2560, height: 1440)
    var shots: [DisplayShot] = []
    var failures: [String] = []
    for screen in NSScreen.screens {
        let frame = screen.frame
        let cgRect = CGRect(
            x: frame.origin.x,
            y: mainFrame.maxY - frame.maxY,
            width: frame.width,
            height: frame.height
        )
        let image = function(cgRect, .optionOnScreenBelowWindow, windowID, [.bestResolution, .boundsIgnoreFraming])?.takeRetainedValue()
        if let image {
            shots.append(DisplayShot(
                displayID: screenNumber(screen) ?? 0,
                image: image,
                scale: screen.backingScaleFactor,
                frame: frame
            ))
        } else {
            failures.append("抓取 \(screen.localizedName) 画面失败")
        }
    }
    if shots.isEmpty {
        throw SnipFailure("capture", failures.first ?? "没有可用的显示器画面")
    }
    return shots
}

// MARK: - 框选图层


final class SelectionWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class SelectionView: NSView {
    weak var controller: SnipController?
    let displayID: CGDirectDisplayID
    let frozen: CGImage
    let scale: CGFloat
    let isPrimary: Bool

    private(set) var selection: CGRect = .zero
    private var anchor: CGPoint = .zero
    private var dragging = false
    private var pointer: CGPoint?

    init(frame: NSRect, displayID: CGDirectDisplayID, frozen: CGImage, scale: CGFloat, isPrimary: Bool) {
        self.displayID = displayID
        self.frozen = frozen
        self.scale = scale
        self.isPrimary = isPrimary
        super.init(frame: frame)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override var isFlipped: Bool { true }

    override var acceptsFirstResponder: Bool { true }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .crosshair)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for area in trackingAreas {
            removeTrackingArea(area)
        }
        let area = NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
    }

    // MARK: 绘制

    override func draw(_ dirtyRect: NSRect) {
        let bounds = self.bounds
        NSImage(cgImage: frozen, size: bounds.size)
            .draw(in: bounds, from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)

        let dim = NSColor.black.withAlphaComponent(0.45)
        dim.setFill()
        if selection.width < 1 || selection.height < 1 {
            bounds.fill()
        } else {
            let cut = selection
            NSRect(x: 0, y: 0, width: bounds.width, height: cut.minY).fill()
            NSRect(x: 0, y: cut.maxY, width: bounds.width, height: max(0, bounds.height - cut.maxY)).fill()
            NSRect(x: 0, y: cut.minY, width: cut.minX, height: cut.height).fill()
            NSRect(x: cut.maxX, y: cut.minY, width: max(0, bounds.width - cut.maxX), height: cut.height).fill()
        }

        if let point = pointer, selection.width < 1, dragging == false {
            NSColor.white.withAlphaComponent(0.45).setStroke()
            let horizontal = NSBezierPath()
            horizontal.move(to: NSPoint(x: 0, y: point.y))
            horizontal.line(to: NSPoint(x: bounds.width, y: point.y))
            horizontal.lineWidth = 0.5
            horizontal.stroke()
            let vertical = NSBezierPath()
            vertical.move(to: NSPoint(x: point.x, y: 0))
            vertical.line(to: NSPoint(x: point.x, y: bounds.height))
            vertical.lineWidth = 0.5
            vertical.stroke()
        }

        if selection.width >= 1, selection.height >= 1 {
            NSColor.black.withAlphaComponent(0.4).setStroke()
            let outline = NSBezierPath(rect: selection)
            outline.lineWidth = 2
            outline.stroke()

            NSColor.white.setStroke()
            let border = NSBezierPath(rect: selection.insetBy(dx: 1, dy: 1))
            border.lineWidth = 1.5
            border.stroke()

            drawSizeBadge()
        }

        if isPrimary, dragging == false {
            drawHint()
        }
    }

    private func drawSizeBadge() {
        let width = Int((selection.width * scale).rounded())
        let height = Int((selection.height * scale).rounded())
        let text = "\(width) x \(height)"
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium),
            .foregroundColor: NSColor.white,
        ]
        let textSize = (text as NSString).size(withAttributes: attributes)
        let padding = NSSize(width: 8, height: 5)
        var origin = NSPoint(x: selection.minX, y: selection.minY - textSize.height - padding.height * 2 - 6)
        if origin.y < 8 {
            origin.y = selection.maxY + 6
        }
        let maxX = bounds.width - textSize.width - padding.width * 2 - 8
        let badge = NSRect(
            x: max(8, min(origin.x, max(8, maxX))),
            y: max(8, min(origin.y, bounds.height - textSize.height - padding.height * 2 - 8)),
            width: textSize.width + padding.width * 2,
            height: textSize.height + padding.height * 2
        )
        NSColor.black.withAlphaComponent(0.72).setFill()
        NSBezierPath(roundedRect: badge, xRadius: 6, yRadius: 6).fill()
        (text as NSString).draw(
            at: NSPoint(x: badge.minX + padding.width, y: badge.minY + padding.height),
            withAttributes: attributes
        )
    }

    private func drawHint() {
        let text = "拖动选择区域   ·   回车确认   ·   ESC 取消"
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 13, weight: .medium),
            .foregroundColor: NSColor.white.withAlphaComponent(0.92),
        ]
        let textSize = (text as NSString).size(withAttributes: attributes)
        let inset = NSSize(width: 14, height: 7)
        let width = textSize.width + inset.width * 2
        let height = textSize.height + inset.height * 2
        let badge = NSRect(x: (bounds.width - width) / 2, y: 28, width: width, height: height)
        guard badge.width > 0, badge.width <= bounds.width else { return }
        NSColor.black.withAlphaComponent(0.58).setFill()
        NSBezierPath(roundedRect: badge, xRadius: 9, yRadius: 9).fill()
        (text as NSString).draw(
            at: NSPoint(x: badge.minX + inset.width, y: badge.minY + inset.height),
            withAttributes: attributes
        )
    }

    // MARK: 鼠标 / 键盘

    override func mouseDown(with event: NSEvent) {
        anchor = convert(event.locationInWindow, from: nil)
        pointer = anchor
        selection = .zero
        dragging = true
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard dragging else { return }
        let point = convert(event.locationInWindow, from: nil)
        pointer = point
        let raw = CGRect(
            x: min(anchor.x, point.x),
            y: min(anchor.y, point.y),
            width: abs(point.x - anchor.x),
            height: abs(point.y - anchor.y)
        )
        selection = raw.intersection(bounds)
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        guard dragging else { return }
        dragging = false
        if selection.width >= 8, selection.height >= 8 {
            controller?.confirm(displayID: displayID, rectInPoints: selection.integral)
        } else {
            selection = .zero
            needsDisplay = true
        }
    }

    override func mouseMoved(with event: NSEvent) {
        pointer = convert(event.locationInWindow, from: nil)
        if selection.width < 1 {
            needsDisplay = true
        }
    }

    override func rightMouseDown(with event: NSEvent) {
        controller?.cancel(reason: "cancel", message: "已取消截图")
    }

    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 53: // esc
            controller?.cancel(reason: "cancel", message: "已取消截图")
        case 36, 76: // return / enter
            if selection.width >= 8, selection.height >= 8 {
                controller?.confirm(displayID: displayID, rectInPoints: selection.integral)
            }
        default:
            super.keyDown(with: event)
        }
    }
}

// MARK: - 控制器

final class SnipController: NSObject, NSApplicationDelegate {
    private let mode: CaptureMode
    private let outputURL: URL
    private let targetPid: pid_t
    private let timeoutMs: Int
    private let forcedRect: CGRect?

    private var windows: [SelectionWindow] = []
    private var shots: [CGDirectDisplayID: DisplayShot] = [:]
    private var finished = false
    private var timeoutItem: DispatchWorkItem?

    init(mode: CaptureMode, outputURL: URL, targetPid: pid_t, timeoutMs: Int, forcedRect: CGRect? = nil) {
        self.mode = mode
        self.outputURL = outputURL
        self.targetPid = targetPid
        self.timeoutMs = max(5_000, timeoutMs)
        self.forcedRect = forcedRect
        super.init()
        let item = DispatchWorkItem { [weak self] in
            self?.cancel(reason: "timeout", message: "框选超时，已取消。")
        }
        timeoutItem = item
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        DispatchQueue.main.async { [weak self] in
            self?.begin()
        }
    }

    private func begin() {
        do {
            let startedAt = Date()
            var windowID: CGWindowID = 0
            if mode == .hide, let hostWindow = hostWindowID(for: targetPid) {
                windowID = hostWindow
                emitJSON(["event": "host-hidden", "hidden": true, "windowID": Int(hostWindow)])
            } else if mode == .hide {
                emitJSON(["event": "host-hidden", "hidden": false])
            }
            let captures = try (mode == .hide && windowID != 0)
                ? captureDisplaysBelowWindow(windowID)
                : captureDisplays()
            emitJSON([
                "event": "capture",
                "mode": mode.rawValue,
                "captureMs": Int(Date().timeIntervalSince(startedAt) * 1000),
            ])
            for shot in captures {
                shots[shot.displayID] = shot
            }
            presentOverlays(captures)
            emitJSON(["event": "overlays-ready", "displays": captures.count])
            if let rect = forcedRect, let display = (captures.first(where: { $0.displayID == mainDisplayID() }) ?? captures.first) {
                // 自动化冒烟测试：不经过鼠标，直接按给定选区确认。
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(400)) { [weak self] in
                    self?.confirm(displayID: display.displayID, rectInPoints: rect)
                }
            }
            if let item = timeoutItem {
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: item)
            }
        } catch {
            fail(error)
        }
    }

    // MARK: 图层

    private func presentOverlays(_ captures: [DisplayShot]) {
        let level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.screenSaverWindow)))
        for shot in captures {
            let screen = NSScreen.screens.first(where: { screenNumber($0) == shot.displayID })
            let frame = screen?.frame ?? shot.frame
            let panel = SelectionWindow(
                contentRect: frame,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.level = level
            panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
            panel.isMovable = false
            panel.ignoresMouseEvents = false
            panel.acceptsMouseMovedEvents = true
            panel.animationBehavior = .none
            let view = SelectionView(
                frame: NSRect(origin: .zero, size: frame.size),
                displayID: shot.displayID,
                frozen: shot.image,
                scale: shot.scale,
                isPrimary: screen === NSScreen.main
            )
            view.controller = self
            panel.contentView = view
            panel.orderFrontRegardless()
            windows.append(panel)
        }

        refocusHostOnExit = true
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }

        let pointerLocation = NSEvent.mouseLocation
        let focused = windows.first(where: { $0.frame.contains(pointerLocation) }) ?? windows.first
        focused?.makeKeyAndOrderFront(nil)
        if let view = focused?.contentView {
            focused?.makeFirstResponder(view)
        }
    }

    private func closeWindows() {
        for window in windows {
            window.orderOut(nil)
        }
        windows.removeAll()
    }

    // MARK: 结果

    func confirm(displayID: CGDirectDisplayID, rectInPoints: CGRect) {
        guard finished == false else { return }
        guard let shot = shots[displayID] else {
            cancel(reason: "cancel", message: "没有可用的显示器画面")
            return
        }
        finished = true
        timeoutItem?.cancel()
        closeWindows()
        do {
            let (cropped, pixelRect) = try cropImage(shot.image, rectInPoints: rectInPoints, scale: shot.scale)
            try writePNG(cropped, to: outputURL)
            var payload = rectPayload(pixelRect)
            payload["ok"] = true
            payload["path"] = outputURL.path
            payload["width"] = cropped.width
            payload["height"] = cropped.height
            payload["scale"] = Double(shot.scale)
            payload["display"] = Int(displayID)
            finish(payload, code: 0)
        } catch {
            fail(error)
        }
    }

    func cancel(reason: String, message: String) {
        guard finished == false else { return }
        finished = true
        timeoutItem?.cancel()
        closeWindows()
        finish(["ok": false, "reason": reason, "message": message], code: 2)
    }

    private func fail(_ error: Error) {
        guard finished == false else { return }
        finished = true
        timeoutItem?.cancel()
        closeWindows()
        let failure = error as? SnipFailure
        finish(
            ["ok": false, "reason": failure?.reason ?? "failed", "message": failure?.message ?? error.localizedDescription],
            code: 3
        )
    }
}

// MARK: - 子命令

var retainedController: SnipController?

func runFreeze(_ args: [String]) -> Never {
    guard let out = argumentValue("--out", args) else { usageAndExit() }
    do {
        let shots = try captureDisplays()
        let shot = mainShot(shots)
        let url = URL(fileURLWithPath: out)
        try writePNG(shot.image, to: url)
        finish(
            ["ok": true, "path": url.path, "width": shot.image.width, "height": shot.image.height, "scale": Double(shot.scale)],
            code: 0
        )
    } catch {
        let failure = error as? SnipFailure
        finish(["ok": false, "reason": failure?.reason ?? "failed", "message": failure?.message ?? error.localizedDescription], code: 3)
    }
}

func runCrop(_ args: [String]) -> Never {
    guard let out = argumentValue("--out", args), let raw = argumentValue("--rect", args) else { usageAndExit() }
    let parts = raw.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    guard parts.count == 4 else {
        finish(["ok": false, "reason": "usage", "message": "--rect needs x,y,w,h"], code: 64)
    }
    do {
        let shots = try captureDisplays()
        let shot = mainShot(shots)
        let scale = argumentValue("--scale", args).flatMap { Double($0) }.map { CGFloat($0) } ?? shot.scale
        let rect = CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
        let (image, pixelRect) = try cropImage(shot.image, rectInPoints: rect, scale: scale)
        let url = URL(fileURLWithPath: out)
        try writePNG(image, to: url)
        var payload = rectPayload(pixelRect)
        payload["ok"] = true
        payload["path"] = url.path
        payload["width"] = image.width
        payload["height"] = image.height
        payload["scale"] = Double(scale)
        finish(payload, code: 0)
    } catch {
        let failure = error as? SnipFailure
        finish(["ok": false, "reason": failure?.reason ?? "failed", "message": failure?.message ?? error.localizedDescription], code: 3)
    }
}

func runCapture(_ args: [String]) -> Never {
    guard let out = argumentValue("--out", args) else { usageAndExit() }
    let mode = CaptureMode(rawValue: argumentValue("--mode", args) ?? "keep") ?? .keep
    let pid = argumentInt("--pid", args).map { pid_t($0) } ?? getpid()
    let timeoutMs = argumentInt("--timeout-ms", args) ?? 300_000

    let application = NSApplication.shared
    let forcedRect: CGRect?
    if let raw = argumentValue("--rect", args) {
        let parts = raw.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        forcedRect = parts.count == 4 ? CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3]) : nil
    } else {
        forcedRect = nil
    }
    let controller = SnipController(
        mode: mode,
        outputURL: URL(fileURLWithPath: out),
        targetPid: pid,
        timeoutMs: timeoutMs,
        forcedRect: forcedRect
    )
    retainedController = controller
    application.delegate = controller
    application.run()
    finish(["ok": false, "reason": "aborted", "message": "selection ended without a result"], code: 3)
}

// MARK: - 入口

@main
struct DshSnip {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        guard let command = args.first else { usageAndExit() }
        switch command {
        case "version":
            finish(
                ["ok": true, "version": toolVersion, "screenCapture": CGPreflightScreenCaptureAccess(), "platform": "macOS"],
                code: 0
            )
        case "freeze":
            runFreeze(args)
        case "crop":
            runCrop(args)
        case "capture":
            runCapture(args)
        default:
            usageAndExit()
        }
    }
}
