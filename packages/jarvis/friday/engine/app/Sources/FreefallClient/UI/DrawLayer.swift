import AppKit
import FreefallCore
import SwiftUI

/// Sizes shared by the renderer and the click test, so a click lands on what
/// is drawn.
enum DrawMetrics {
    static let labelFont = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
    static let textFont = NSFont.systemFont(ofSize: 15, weight: .semibold)
    static let cardFont = NSFont.systemFont(ofSize: 15.5, weight: .regular)
    static let badge: CGFloat = 26
    static let close: CGFloat = 18
    static let cardWidth: CGFloat = 320
    static let answerWidth: CGFloat = 420
    static let answerMaxHeight: CGFloat = 420
    /// Reserved horizontal offset before drawn pill/text labels (0 when no emblem precedes labels).
    static let mark: CGFloat = 0
    static let markSpan: CGFloat = 0
    static let cardHeader: CGFloat = 0

    static func textSize(_ s: String, font: NSFont, width: CGFloat = 1000) -> CGSize {
        let r = (s as NSString).boundingRect(with: CGSize(width: width, height: 2000),
                                             options: [.usesLineFragmentOrigin, .usesFontLeading],
                                             attributes: [.font: font])
        return CGSize(width: ceil(r.width), height: ceil(r.height))
    }

    /// A label pill's frame, its top centred under `anchor` (global points).
    static func labelRect(_ text: String, icon: String?, at anchor: CGPoint) -> CGRect {
        let t = textSize(text, font: labelFont, width: 280)
        let w = t.width + 20 + markSpan + (icon == nil ? 0 : 18), h = max(22, t.height + 8)
        return CGRect(x: anchor.x - w / 2, y: anchor.y, width: w, height: h)
    }

    /// Where a shape's label goes (the pill's top centre): beside the shape
    /// when there is room on the display, else under it, else over it. Beside
    /// covers the least of the app: lists and forms run down, not across.
    static func labelAnchor(for item: DrawItem, bounds: CGRect?) -> CGPoint {
        let p = item.place
        let size = labelRect(item.spec.text ?? "", icon: nil, at: .zero).size
        switch item.spec.shape {
        case .arrow, .line:
            let a = p.points.first ?? p.anchor, b = p.points.last ?? p.anchor
            // At the tail, away from the head.
            let up = a.y <= b.y
            return CGPoint(x: a.x, y: up ? a.y - size.height - 8 : a.y + 8)
        case .step:
            // Left of the badge (the margin, or outside the window), else right of it.
            let left = CGPoint(x: p.anchor.x - DrawMetrics.badge / 2 - 6 - size.width / 2, y: p.anchor.y - size.height / 2)
            if bounds.map({ left.x - size.width / 2 >= $0.minX + 8 }) ?? true { return left }
            return CGPoint(x: p.anchor.x + DrawMetrics.badge / 2 + 6 + size.width / 2, y: p.anchor.y - size.height / 2)
        default:
            let side = CGPoint(x: p.rect.maxX + 10 + size.width / 2, y: p.rect.midY - size.height / 2)
            if bounds.map({ side.x + size.width / 2 <= $0.maxX - 8 }) ?? true { return side }
            let below = CGPoint(x: p.rect.midX, y: p.rect.maxY + 8)
            if let b = bounds, below.y + size.height + 8 > b.maxY { return CGPoint(x: p.rect.midX, y: p.rect.minY - size.height - 8) }
            return below
        }
    }

    struct CardStyle {
        let fontSize: CGFloat
        let maxWidth: CGFloat
        let padH: CGFloat
        let padV: CGFloat
        let cornerRadius: CGFloat
    }

    static func resolvedCardStyle(text: String, spec: DrawSpec) -> CardStyle {
        let plain = AnswerBlock.plain(text)
        let body = plain.isEmpty ? text : plain
        let hasStructure = text.contains("##") || text.contains("```") || text.contains("\n- ") || text.contains("\n1.")
        let autoFont: CGFloat
        let autoMaxW: CGFloat
        if body.count <= 40 && !hasStructure {
            autoFont = 24; autoMaxW = 560
        } else if body.count <= 120 && !hasStructure {
            autoFont = 19; autoMaxW = 520
        } else {
            autoFont = 15.5; autoMaxW = 480
        }
        let fs = spec.fontSize.map { CGFloat($0) } ?? autoFont
        let defaultW: CGFloat = spec.fontSize != nil ? (fs >= 22 ? 560 : 500) : autoMaxW
        let maxW = spec.cardWidth.map { CGFloat($0) } ?? defaultW
        let padH = max(14, min(26, round(fs * 1.05)))
        let padV = max(11, min(20, round(fs * 0.78)))
        let radius = max(16, min(24, round(fs * 0.92)))
        return CardStyle(fontSize: fs, maxWidth: maxW, padH: padH, padV: padV, cornerRadius: radius)
    }

    static func cardSize(_ text: String, spec: DrawSpec) -> CGSize {
        let style = resolvedCardStyle(text: text, spec: spec)
        let font = NSFont.systemFont(ofSize: style.fontSize, weight: .regular)
        let t = textSize(text, font: font, width: style.maxWidth - style.padH * 2)
        return CGSize(
            width: min(style.maxWidth, max(160, t.width + style.padH * 2 + 8)),
            height: max(46, t.height + style.padV * 2 + 4)
        )
    }

    static func answerEstimate(_ text: String, spec: DrawSpec) -> CGSize {
        let style = resolvedCardStyle(text: text, spec: spec)
        let plain = AnswerBlock.plain(text)
        let font = NSFont.systemFont(ofSize: style.fontSize, weight: .regular)
        let t = textSize(plain.isEmpty ? text : plain, font: font, width: style.maxWidth - style.padH * 2)
        return CGSize(
            width: min(style.maxWidth, max(180, t.width + style.padH * 2 + 12)),
            height: min(answerMaxHeight, max(48, t.height + style.padV * 2 + 6 + 8 * CGFloat(text.filter { $0 == "\n" }.count)))
        )
    }

    /// Where a card or the answer sits, in global points.
    static func cardRect(for item: DrawItem, bounds: CGRect, pointer: CGPoint) -> CGRect {
        let text = item.spec.text ?? ""
        if item.spec.shape == .answer {
            let size = answerEstimate(text, spec: item.spec)
            let target: CGRect? = item.spec.nums.isEmpty && item.spec.element == nil ? nil
                : (item.onElement ? item.place.rect : CGRect(origin: item.place.anchor, size: .zero))
            return OverlayGeometry.placeCard(size: size, near: target, pointer: pointer, in: bounds)
        }
        let size = cardSize(text, spec: item.spec)
        let a = item.place.anchor
        return OverlayGeometry.placeCard(size: size, near: CGRect(origin: a, size: .zero),
                                         pointer: pointer, in: bounds, margin: 12, topInset: 48)
    }

    /// The close button of a drawing: its top-right corner.
    static func closeRect(for item: DrawItem) -> CGRect {
        let p = item.place
        let corner: CGPoint
        switch item.spec.shape {
        case .arrow, .line: corner = p.points.first ?? p.anchor
        case .step, .label, .text: corner = CGPoint(x: p.anchor.x + 14, y: p.anchor.y - 14)
        default: corner = CGPoint(x: p.rect.maxX, y: p.rect.minY)
        }
        return CGRect(x: corner.x - close / 2, y: corner.y - close / 2, width: close, height: close)
    }
}

extension DrawItem {
    var color: Color {
        if let c = DrawColor.rgba(spec.color) { return Color(.sRGB, red: c.r, green: c.g, blue: c.b, opacity: c.a) }
        return Theme.Palette.canopy
    }

    var lineWidth: CGFloat {
        if let w = spec.width { return CGFloat(w) }
        switch spec.shape {
        case .marker: return 16
        case .arrow: return 3.5
        case .stroke, .pen: return 3.5
        default: return 3
        }
    }

    /// The stroked path of a shape (global points), nil for badges, text and cards.
    var path: Path? {
        let p = place
        switch spec.shape {
        case .box, .highlight:
            return Path(roundedRect: p.rect, cornerRadius: min(8, min(p.rect.width, p.rect.height) / 3))
        case .circle, .ellipse:
            // Start at the top so the pen draws it the way a hand would.
            var path = Path()
            let c = CGPoint(x: p.rect.midX, y: p.rect.midY), rx = p.rect.width / 2, ry = p.rect.height / 2
            let n = 72
            for i in 0...n {
                let a = CGFloat(-Double.pi / 2 + 2 * Double.pi * Double(i) / Double(n))
                let q = CGPoint(x: c.x + rx * cos(a), y: c.y + ry * sin(a))
                if i == 0 { path.move(to: q) } else { path.addLine(to: q) }
            }
            path.closeSubpath()
            return path
        case .line:
            guard let a = p.points.first, let b = p.points.last else { return nil }
            var path = Path()
            path.move(to: a)
            path.addLine(to: b)
            return path
        case .arrow:
            guard let a = p.points.first, let b = p.points.last else { return nil }
            var path = Path()
            path.move(to: a)
            if let c = DrawGeometry.arrowControl(from: a, to: b, straight: spec.straight) {
                path.addQuadCurve(to: b, control: c)
            } else {
                path.addLine(to: b)
            }
            return path
        case .stroke, .pen, .marker:
            guard let first = p.points.first else { return nil }
            var path = Path()
            path.move(to: first)
            for s in Smooth.segments(p.points) { path.addCurve(to: s.end, control1: s.c1, control2: s.c2) }
            return path
        case .erase, .step, .label, .card, .text, .answer:
            return nil
        }
    }

    var isCard: Bool { spec.shape == .card || spec.shape == .answer }
}

/// Every drawing on one display, at one moment. Pure: the live overlay and
/// the screenshot tool render the same view.
struct DrawLayerContent: View {
    let items: [DrawItem]
    let time: Double
    /// The display, in global points.
    let bounds: CGRect
    var hover: String?
    var pointer: CGPoint = .zero
    var reduceMotion = Theme.Motion.reduce
    var onDismiss: (String) -> Void = { _ in }
    var onCardFrame: (String, CGRect) -> Void = { _, _ in }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            Canvas { ctx, _ in
                ctx.translateBy(x: -bounds.minX, y: -bounds.minY)
                for item in items where !item.isCard {
                    DrawRenderer.draw(item, in: &ctx, time: time, bounds: bounds, hover: hover == item.id, reduce: reduceMotion)
                }
                for item in items where item.isCard && (item.spec.element != nil || !item.spec.nums.isEmpty) {
                    DrawRenderer.connector(item, card: DrawMetrics.cardRect(for: item, bounds: bounds, pointer: pointer),
                                           in: &ctx, time: time)
                }
            }
            .allowsHitTesting(false)
            ForEach(items.filter(\.isCard)) { item in
                let text = item.spec.text ?? ""
                let style = DrawMetrics.resolvedCardStyle(text: text, spec: item.spec)
                let r = DrawMetrics.cardRect(for: item, bounds: bounds, pointer: pointer)
                let k = item.progress(at: time, reduceMotion: reduceMotion)
                Group {
                    if item.spec.shape == .answer {
                        AnswerCard(text: text, icon: item.spec.icon, accent: item.color,
                                   width: r.width, style: style, onClose: { onDismiss(item.id) })
                    } else {
                        NoteCard(text: text, icon: item.spec.icon, accent: item.color,
                                 style: style, onClose: { onDismiss(item.id) })
                            .frame(width: r.width, alignment: .leading)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .background(GeometryReader { g in
                    Color.clear.onAppear { onCardFrame(item.id, g.frame(in: .named("draw")).offsetBy(dx: bounds.minX, dy: bounds.minY)) }
                        .onChange(of: g.size) { _ in onCardFrame(item.id, g.frame(in: .named("draw")).offsetBy(dx: bounds.minX, dy: bounds.minY)) }
                })
                .opacity(item.opacity(at: time))
                .scaleEffect(reduceMotion ? 1 : 0.96 + 0.04 * k, anchor: .topLeading)
                .offset(x: r.minX - bounds.minX, y: r.minY - bounds.minY)
            }
        }
        .coordinateSpace(name: "draw")
        .frame(width: bounds.width, height: bounds.height, alignment: .topLeading)
    }
}

enum DrawRenderer {
    static func draw(_ item: DrawItem, in ctx: inout GraphicsContext, time: Double, bounds: CGRect, hover: Bool, reduce: Bool) {
        let alpha = item.opacity(at: time)
        guard alpha > 0.001 else { return }
        var c = ctx
        c.opacity = alpha
        let k = item.progress(at: time, reduceMotion: reduce)
        let color = item.color
        let w = item.lineWidth
        switch item.spec.shape {
        case .step:
            badge(item, in: &c, progress: k, reduce: reduce, bounds: bounds)
        case .label:
            pill(item.spec.text ?? "", icon: item.spec.icon, at: item.place.anchor, color: color, in: &c)
        case .text:
            text(item.spec.text ?? "", at: item.place.anchor, color: color,
                 fontSize: item.spec.fontSize.map { CGFloat($0) }, in: &c)
        default:
            guard let full = item.path else { break }
            let path = k < 1 ? full.trimmedPath(from: 0, to: k) : full
            if item.spec.shape == .marker {
                c.stroke(path, with: .color(color.opacity(0.38)), style: StrokeStyle(lineWidth: w, lineCap: .round, lineJoin: .round))
                break
            }
            // Soft glow, a dark halo for light backgrounds, then the ink.
            c.drawLayer { l in
                l.addFilter(.blur(radius: 5))
                l.stroke(path, with: .color(color.opacity(0.55)), style: StrokeStyle(lineWidth: w + 5, lineCap: .round, lineJoin: .round))
            }
            c.stroke(path, with: .color(.black.opacity(0.28)), style: StrokeStyle(lineWidth: w + 2.5, lineCap: .round, lineJoin: .round))
            c.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: w, lineCap: .round, lineJoin: .round))
            if (item.spec.shape == .box || item.spec.shape == .highlight), k >= 1 {
                c.fill(full, with: .color(color.opacity(0.08)))
            }
            if item.spec.shape == .arrow, k > 0.8, let a = item.place.points.first, let b = item.place.points.last {
                var h = c
                h.opacity = alpha * min(1, (k - 0.8) / 0.2)
                head(from: a, to: b, straight: item.spec.straight, width: w, color: color, in: &h)
            }
            if let label = item.spec.text, !label.isEmpty, k > 0.6 {
                var l = c
                l.opacity = alpha * min(1, (k - 0.6) / 0.4)
                pill(label, icon: nil, at: DrawMetrics.labelAnchor(for: item, bounds: bounds), color: color, in: &l)
            }
        }
        if hover { closeButton(DrawMetrics.closeRect(for: item), in: &ctx) }
    }

    static func head(from a: CGPoint, to b: CGPoint, straight: Bool, width: CGFloat, color: Color, in c: inout GraphicsContext) {
        let control = DrawGeometry.arrowControl(from: a, to: b, straight: straight)
        let angle = DrawGeometry.headAngle(from: a, to: b, control: control)
        let size = 11 + Double(width) * 1.6
        let (l, r) = DrawGeometry.headCorners(tip: b, angle: angle, size: size)
        var tip = Path()
        tip.move(to: b)
        tip.addLine(to: l)
        tip.addLine(to: r)
        tip.closeSubpath()
        c.stroke(tip, with: .color(.black.opacity(0.28)), style: StrokeStyle(lineWidth: 2.5, lineJoin: .round))
        c.fill(tip, with: .color(color))
    }

    static func pill(_ text: String, icon: String?, at anchor: CGPoint, color: Color, in c: inout GraphicsContext) {
        guard !text.isEmpty else { return }
        let r = DrawMetrics.labelRect(text, icon: icon, at: anchor)
        let shape = Path(roundedRect: r, cornerRadius: r.height / 2)
        c.drawLayer { l in
            l.addFilter(.shadow(color: .black.opacity(0.25), radius: 4, y: 2))
            l.fill(shape, with: .color(color))
        }
        c.stroke(shape, with: .color(.white.opacity(0.85)), lineWidth: 1)
        var x = r.minX + 10
        if let icon {
            let img = c.resolve(Image(systemName: icon))
            c.draw(img, in: CGRect(x: x, y: r.midY - 7, width: 14, height: 14))
            x += 18
        }
        let t = c.resolve(Text(text).font(Font(DrawMetrics.labelFont)).foregroundColor(.white))
        c.draw(t, at: CGPoint(x: x, y: r.midY), anchor: .leading)
    }

    static func text(_ s: String, at p: CGPoint, color: Color, fontSize: CGFloat? = nil, in c: inout GraphicsContext) {
        let font = NSFont.systemFont(ofSize: fontSize ?? 18, weight: .semibold)
        var l = c
        l.addFilter(.shadow(color: .black.opacity(0.65), radius: 3, y: 1))
        l.draw(l.resolve(Text(s).font(Font(font)).foregroundColor(color)),
               at: CGPoint(x: p.x, y: p.y), anchor: .leading)
    }

    /// The Freefall mark: a small disc with an "F", the same on every drawn word.
    static func mark(at p: CGPoint, disc: Color, ink: Color, in c: inout GraphicsContext) {
        let d = DrawMetrics.mark
        let r = CGRect(x: p.x - d / 2, y: p.y - d / 2, width: d, height: d)
        c.fill(Path(ellipseIn: r), with: .color(disc))
        let f = c.resolve(Text("F").font(.system(size: 9.5, weight: .heavy, design: .rounded)).foregroundColor(ink))
        c.draw(f, at: p)
    }

    static func badge(_ item: DrawItem, in c: inout GraphicsContext, progress k: Double, reduce: Bool, bounds: CGRect? = nil) {
        let p = item.place.anchor
        // A small pop: 0.6 -> 1.08 -> 1.
        let s = reduce ? 1 : (k < 0.7 ? 0.6 + 0.48 * k / 0.7 : 1.08 - 0.08 * (k - 0.7) / 0.3)
        let d = DrawMetrics.badge * s
        let r = CGRect(x: p.x - d / 2, y: p.y - d / 2, width: d, height: d)
        c.drawLayer { l in
            l.addFilter(.shadow(color: .black.opacity(0.3), radius: 4, y: 2))
            l.fill(Path(ellipseIn: r), with: .color(item.color))
        }
        c.stroke(Path(ellipseIn: r), with: .color(.white), lineWidth: 2)
        let n = c.resolve(Text("\(item.spec.step ?? 1)").font(.system(size: 13 * s, weight: .bold, design: .rounded)).foregroundColor(.white))
        c.draw(n, at: p)
        if let label = item.spec.text, !label.isEmpty, k > 0.5 {
            var a = DrawMetrics.labelAnchor(for: item, bounds: bounds)
            if item.spec.icon != nil { a.x += 9 }
            pill(label, icon: item.spec.icon, at: a, color: item.color, in: &c)
        }
    }

    static func closeButton(_ r: CGRect, in c: inout GraphicsContext) {
        c.drawLayer { l in
            l.addFilter(.shadow(color: .black.opacity(0.3), radius: 3, y: 1))
            l.fill(Path(ellipseIn: r), with: .color(Color(nsColor: .windowBackgroundColor).opacity(0.95)))
        }
        c.stroke(Path(ellipseIn: r), with: .color(.primary.opacity(0.15)), lineWidth: 0.5)
        var x = Path()
        let i = r.insetBy(dx: 5.5, dy: 5.5)
        x.move(to: CGPoint(x: i.minX, y: i.minY))
        x.addLine(to: CGPoint(x: i.maxX, y: i.maxY))
        x.move(to: CGPoint(x: i.maxX, y: i.minY))
        x.addLine(to: CGPoint(x: i.minX, y: i.maxY))
        c.stroke(x, with: .color(.primary.opacity(0.8)), style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
    }

    /// A thin dashed line from a card to what it is about.
    static func connector(_ item: DrawItem, card: CGRect, in c: inout GraphicsContext, time: Double) {
        let target = item.onElement ? item.place.rect : CGRect(origin: item.place.anchor, size: .zero)
        let from = DrawGeometry.edgePoint(of: card, from: CGPoint(x: target.midX, y: target.midY),
                                          center: CGPoint(x: card.midX, y: card.midY))
        let to = DrawGeometry.edgePoint(of: target.insetBy(dx: -4, dy: -4), from: from,
                                        center: CGPoint(x: target.midX, y: target.midY))
        guard hypot(to.x - from.x, to.y - from.y) > 12 else { return }
        var path = Path()
        path.move(to: from)
        path.addLine(to: to)
        var l = c
        l.opacity = item.opacity(at: time) * 0.8
        l.stroke(path, with: .color(item.color), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 4]))
        l.fill(Path(ellipseIn: CGRect(x: to.x - 3, y: to.y - 3, width: 6, height: 6)), with: .color(item.color))
    }
}

/// A small capsule button on the answer card.
struct CardButton: View {
    let title: String?
    let symbol: String
    let help: String
    let action: () -> Void
    @ViewState private var hover = false

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 10, weight: .bold))
            if let title { Text(title).font(Theme.Typography.caption) }
        }
        .foregroundStyle(Theme.Palette.ink2)
        .padding(.horizontal, title == nil ? 6 : 8)
        .frame(height: 22)
        .background(Capsule().fill(Theme.Palette.ink.opacity(hover ? 0.12 : 0.06)))
        .contentShape(Capsule())
        .onHover { hover = $0 }
        .onTapGesture(perform: action)
        .help(help)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(help)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, action)
    }
}

/// A short dark semi-transparent note (`card`) floating over the screen;
/// clicking the card dismisses it.
struct NoteCard: View {
    let text: String
    let icon: String?
    let accent: Color
    let style: DrawMetrics.CardStyle
    var onClose: () -> Void = {}

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous)
        Text(text)
            .font(.system(size: style.fontSize, weight: .regular))
            .foregroundStyle(Color.white.opacity(0.96))
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, style.padH)
            .padding(.vertical, style.padV)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(shape.fill(Color.black.opacity(0.84)))
            .overlay(shape.stroke(Color.white.opacity(0.18), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.28), radius: 12, y: 6)
            .contentShape(Rectangle())
            .onTapGesture(perform: onClose)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Friday note: \(text)")
            .accessibilityHint("Click or press Escape to dismiss")
    }
}

/// Floating reply overlay card (`answer`): dark translucent glass with
/// crisp white typography; scrolls when long; clicking the card dismisses it.
struct AnswerCard: View {
    let text: String
    let icon: String?
    let accent: Color
    var width: CGFloat = DrawMetrics.answerWidth
    let style: DrawMetrics.CardStyle
    var onClose: () -> Void = {}

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous)
        ViewThatFits(in: .vertical) {
            blocks
            ScrollView(.vertical) { blocks }
        }
        .frame(maxHeight: DrawMetrics.answerMaxHeight)
        .frame(width: width, alignment: .leading)
        .background(shape.fill(Color.black.opacity(0.84)))
        .overlay(shape.stroke(Color.white.opacity(0.18), lineWidth: 1))
        .shadow(color: Color.black.opacity(0.32), radius: 14, y: 6)
        .contentShape(Rectangle())
        .onTapGesture(perform: onClose)
        // Belt and braces with attributed(): no URL ever opens from the card.
        .environment(\.openURL, OpenURLAction { _ in .discarded })
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Friday reply")
        .accessibilityHint("Click or press Escape to dismiss")
    }

    var blocks: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(AnswerBlock.parse(text).enumerated()), id: \.offset) { _, b in block(b) }
        }
        .padding(.horizontal, style.padH)
        .padding(.vertical, style.padV)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    func inline(_ s: String) -> Text { Text(Self.attributed(s)) }

    /// Bold, italic and code from inline markdown, never a live link: a
    /// `[text](url)` or `<url>` becomes plain text, so nothing on the card
    /// opens a page in one click past the gate (the model wrote it).
    static func attributed(_ s: String) -> AttributedString {
        var md = (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(s)
        let linked = md.runs.filter { $0.link != nil }.map(\.range)
        for r in linked { md[r].link = nil }
        return md
    }

    @ViewBuilder func block(_ b: AnswerBlock) -> some View {
        switch b {
        case .heading(let level, let t):
            inline(t).font(.system(size: style.fontSize + (level == 1 ? 2 : 1), weight: .semibold)).foregroundStyle(Color.white.opacity(0.98))
                .padding(.top, 2)
        case .paragraph(let t):
            inline(t).font(.system(size: style.fontSize)).foregroundStyle(Color.white.opacity(0.96)).fixedSize(horizontal: false, vertical: true)
        case .bullet(let t):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle().fill(Color.white.opacity(0.75)).frame(width: 5, height: 5).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                inline(t).font(.system(size: style.fontSize)).foregroundStyle(Color.white.opacity(0.96)).fixedSize(horizontal: false, vertical: true)
            }
        case .numbered(let n, let t):
            let badgeSize = max(18, round(style.fontSize * 1.15))
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(n)").font(.system(size: max(11, round(style.fontSize * 0.72)), weight: .bold, design: .rounded)).foregroundStyle(.black)
                    .frame(width: badgeSize, height: badgeSize).background(Circle().fill(Color.white.opacity(0.9)))
                inline(t).font(.system(size: style.fontSize)).foregroundStyle(Color.white.opacity(0.96)).fixedSize(horizontal: false, vertical: true)
            }
        case .code(let t):
            Text(t).font(.system(size: max(12, style.fontSize - 2), design: .monospaced)).foregroundStyle(Color.white.opacity(0.94))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8)
                .background(RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.12)))
        case .rule:
            Divider().overlay(Color.white.opacity(0.16))
        }
    }
}
