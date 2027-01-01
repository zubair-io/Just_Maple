import Foundation

@main struct AppleHome {
    static func main() throws {
        let trusted = "https://maple.example.org:4443"
        let configured = NativeExchange.configuredHome(bundle: trusted, environment: "https://other.example.org")
        precondition(configured?.absoluteString == trusted)
        precondition(NativeExchange.configuredHome(bundle: nil, environment: trusted) == nil)
        for invalid in ["http://localhost:4381", "https://user@maple.example.org",
                        "https://maple.example.org/path", "https://maple.example.org?q=x",
                        "https://maple.example.org#stop", "https://maple.example.org:443",
                        "https://maple.example.org/", "https://", "https://maple.example.org:65536"] {
            precondition(NativeExchange.configuredHome(bundle: invalid, environment: nil) == nil)
        }
        let exchange = try NativeExchange(home: configured!)
        let request = try exchange.start()
        precondition(request.host == configured?.host && request.port == 4443)
        precondition(NativeExchange.permits(request, home: configured!))
        for invalid in ["https://maple.example.org", "https://maple.example.org.evil.test:4443",
                        "https://guest@maple.example.org:4443", "http://maple.example.org:4443", "file:///"] {
            precondition(!NativeExchange.permits(URL(string: invalid)!, home: configured!))
        }
        print("Release origin and navigation checks passed")
    }
}
