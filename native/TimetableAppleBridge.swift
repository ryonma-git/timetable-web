import Foundation
import WebKit

@MainActor
final class TimetableAppleBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let selectedURL: () -> URL
    private var appURL: URL { selectedURL() }
    private var reading = false
    init(appURL: @escaping () -> URL) { self.selectedURL = appURL }

    private func trusted(_ url: URL?) -> Bool {
        guard let url, url.scheme == appURL.scheme, url.host == appURL.host, url.port == appURL.port,
              url.user == nil, url.password == nil else { return false }
        let path = url.standardized.path
        let root = appURL.standardized.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return root.isEmpty || path == "/" + root || path.hasPrefix("/" + root + "/")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, trusted(message.frameInfo.request.url), trusted(message.webView?.url),
              origin.protocol == appURL.scheme, origin.host == appURL.host,
              origin.port == (appURL.port ?? 0) || origin.port == (appURL.port ?? (appURL.scheme == "https" ? 443 : 80)),
              let input = message.body as? [String: Any] else { replyHandler(nil, "この画面からは利用できません。"); return }
        let isRead = input["action"] as? String == "read"
        if isRead && reading { replyHandler(["error": "別の読み取りが終了してから実行してください。"], nil); return }
        if isRead { reading = true }
        Task {
            let result: [String: Any]
            #if os(macOS)
            if message.name == "timetableQwenAI" {
                result = await TimetableQwenAI.result(for: input)
            } else {
                result = await TimetableAppleAI.result(for: input)
            }
            #else
            result = await TimetableAppleAI.result(for: input)
            #endif
            if isRead { reading = false }
            replyHandler(result, nil)
        }
    }
}

enum TimetableSite: String, CaseIterable {
    case legacy, cloud
    private static let key = "timetable.selected-site"
    static var current: Self {
        get { Self(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .legacy }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
    }
    var title: String { self == .legacy ? "従来版（GitHub Pages）" : "アカウント連携版（Vercel）" }
    var url: URL {
        switch self {
        case .legacy: return URL(string: "https://ryonma-git.github.io/timetable-web/")!
        case .cloud: return URL(string: "https://ryonma-timetable.vercel.app/")!
        }
    }
    func opensInBrowser(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        let path = url.standardized.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let root = self.url.standardized.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return url.scheme == self.url.scheme && url.host == self.url.host && url.port == self.url.port &&
            url.user == nil && url.password == nil && path == root &&
            (components.queryItems?.contains(URLQueryItem(name: "open", value: "system-browser")) ?? false)
    }
    static let switchMessage = "この端末の時間割は接続先ごとに保存されます。今の時間割を引き継ぐ場合は、切り替え前に .timetable ファイルを保存し、切り替え先で開いてください。接続先は後から戻せます。"
}
