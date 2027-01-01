import SwiftUI
#if os(macOS)
import UserNotifications
#endif

@main struct MyApp: App {
    #if os(macOS)
    init() {
        UNUserNotificationCenter.current().delegate = MacNotices.shared
    }
    #endif
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
