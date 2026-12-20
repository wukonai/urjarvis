import Foundation
import FreefallCore

/// Connection lifecycle state for one socket at a time. Every operation
/// carries the generation it was started under, so a late callback from a
/// replaced or closed socket can never open, close or report the current one.
struct ConnectionGate: Equatable {
    private(set) var generation = 0
    private(set) var open = false
    private(set) var closed = true

    /// A new connection starts; returns its generation.
    mutating func begin() -> Int {
        generation += 1
        open = false
        closed = false
        return generation
    }

    /// The socket opened. False for a stale generation.
    @discardableResult
    mutating func markOpen(_ gen: Int) -> Bool {
        guard gen == generation, !closed else { return false }
        open = true
        return true
    }

    /// The socket ended. True only for the current generation, once.
    @discardableResult
    mutating func markClosed(_ gen: Int) -> Bool {
        guard gen == generation, !closed else { return false }
        closed = true
        open = false
        return true
    }

    /// The owner closed intentionally: stale callbacks are ignored from here.
    mutating func cancel() {
        generation += 1
        closed = true
        open = false
    }
}

/// One WebSocket to the brain (`/v1/session`). Text frames are JSON
/// envelopes, binary frames are media. Callbacks arrive on the main queue.
public final class BrainConnection: NSObject, URLSessionWebSocketDelegate {
    public let url: URL
    public var onEvent: ((Envelope) -> Void)?
    public var onMedia: ((MediaFrame) -> Void)?
    public var onOpen: (() -> Void)?
    public var onClose: ((String) -> Void)?
    var task: URLSessionWebSocketTask?
    lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
    public private(set) var isOpen = false
    public private(set) var sentFrames = 0
    public private(set) var sentEvents = 0

    /// Serializes task, connection state, counters and generation.
    private let lock = NSLock()
    private var gate = ConnectionGate()

    public init(url: URL) { self.url = url }

    public func connect() {
        let t: URLSessionWebSocketTask
        lock.lock()
        let gen = gate.begin()
        t = session.webSocketTask(with: url)
        task = t
        lock.unlock()
        t.maximumMessageSize = 16 << 20
        t.resume()
        receive(t, gen)
    }

    public func close() {
        lock.lock()
        gate.cancel()
        let old = task
        task = nil
        isOpen = false
        lock.unlock()
        old?.cancel(with: .normalClosure, reason: nil)
    }

    /// Tests read outgoing events here (no socket needed).
    var sentTap: ((Envelope) -> Void)?

    public func send(_ env: Envelope) {
        guard let text = try? env.encoded() else { return }
        lock.lock()
        let gen = gate.generation
        let t = task
        sentEvents += 1
        lock.unlock()
        sentTap?(env)
        t?.send(.string(text)) { [weak self] err in
            if let err { self?.closed(gen, "send failed: \(err.localizedDescription)") }
        }
    }

    public func send(media: MediaFrame) {
        lock.lock()
        let gen = gate.generation
        let t = task
        sentFrames += 1
        lock.unlock()
        t?.send(.data(media.encoded())) { [weak self] err in
            if let err { self?.closed(gen, "send failed: \(err.localizedDescription)") }
        }
    }

    private func receive(_ t: URLSessionWebSocketTask, _ gen: Int) {
        t.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let e):
                self.closed(gen, e.localizedDescription)
            case .success(let msg):
                self.lock.lock()
                let current = self.gate.generation == gen && self.task === t
                self.lock.unlock()
                guard current else { return }
                if case .string(let s) = msg, let env = try? Envelope.decode(s) {
                    DispatchQueue.main.async { self.onEvent?(env) }
                } else if case .data(let d) = msg, let m = try? MediaFrame.decode(d) {
                    DispatchQueue.main.async { self.onMedia?(m) }
                }
                self.receive(t, gen)
            }
        }
    }

    /// The socket `gen` ended. A stale socket's failure is ignored, and the
    /// close is reported once per connection.
    func closed(_ gen: Int, _ why: String) {
        lock.lock()
        guard gate.markClosed(gen) else {
            lock.unlock()
            return
        }
        task = nil
        isOpen = false
        lock.unlock()
        DispatchQueue.main.async { self.onClose?(why) }
    }

    /// Whether socket `gen` is still the current one.
    private func isCurrent(_ gen: Int, _ t: URLSessionWebSocketTask) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return gate.generation == gen && task === t
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        lock.lock()
        guard task === webSocketTask, gate.markOpen(gate.generation) else {
            lock.unlock()
            return
        }
        let gen = gate.generation
        isOpen = true
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isCurrent(gen, webSocketTask) else { return }
            self.onOpen?()
        }
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                           didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
    {
        lock.lock()
        guard task === webSocketTask else {
            lock.unlock()
            return
        }
        let gen = gate.generation
        lock.unlock()
        let r = reason.map { String(decoding: $0, as: UTF8.self) } ?? ""
        closed(gen, "closed (\(closeCode.rawValue))\(r.isEmpty ? "" : ": " + r)")
    }
}
