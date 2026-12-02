import Foundation

struct OrderPreview: Identifiable {
  let id: Int
  let side: String
  let name: String
  let quantity: String
  let price: String
  let amount: String
  let type: String
  var quantityPriceLabel: String {
    let separator = ["시장가", "가격 미정"].contains(price) ? " · " : " × "
    return "\(quantity)주\(separator)\(price)"
  }
  var isUnfilled: Bool {
    ["미체결", "거부", "거절", "취소", "실패", "미전송", "미제출"].contains { type.contains($0) }
  }
}

/// Plan and execution messages are snapshots of the same day's orders.
/// Keep fills separate, while advancing the order card to its submitted state.
struct OrderActivity: Identifiable {
  let id: String
  let message: ThreadMessage
  let plan: ThreadMessage?
  let result: ThreadMessage?

  init(id: String, message: ThreadMessage, plan: ThreadMessage?, result: ThreadMessage? = nil) {
    self.id = id
    self.message = message
    self.plan = plan
    self.result = result
  }

  var isSubmission: Bool { message.activityTitle == "주문 제출" }
  var showsSubmissionSummary: Bool { isSubmission && message.orderPreviews.isEmpty }
  var submissionStatus: String? {
    guard isSubmission else { return nil }
    let rows = message.orderPreviews
    if rows.isEmpty {
      let summary = message.body.components(separatedBy: .newlines).first ?? ""
      return summary == "제출 완료" ? "완료" : summary.isEmpty ? "확인 대기" : summary
    }
    let completed = rows.filter {
      ["제출 완료", "체결 완료"].contains(where: $0.type.contains)
    }.count
    if rows.allSatisfy({ $0.type.contains("미제출") }) { return "미제출" }
    if rows.contains(where: \.isUnfilled) {
      // A later order result closes the submission step, even if rows were cancelled.
      if result != nil { return "완료" }
      if rows.allSatisfy({ $0.type.contains("취소") }) { return "취소" }
      if completed > 0 && rows.allSatisfy({
        $0.type.contains("취소") || $0.type.contains("제출 완료") || $0.type.contains("체결 완료")
      }) { return "일부 취소" }
      return completed > 0 ? "일부 제출" : "확인 필요"
    }
    if completed == rows.count { return "완료" }
    return completed > 0 ? "일부 제출" : "확인 대기"
  }
  var orders: [OrderPreview] {
    let rows = message.orderPreviews
    guard showsSubmissionSummary, let plan else { return rows }
    // Historical execution summaries have counts, but no per-order outcome.
    // Preserve the plan's amounts without claiming each order was submitted.
    return plan.orderPreviews.map {
      OrderPreview(
        id: $0.id, side: $0.side, name: $0.name, quantity: $0.quantity,
        price: $0.price, amount: $0.amount,
        type: $0.type.components(separatedBy: " · ").filter { $0 != "예정" }.joined(separator: " · "))
    }
  }

  static func timeline(_ messages: [ThreadMessage]) -> [OrderActivity] {
    let messages = messages.filter(\.isOrderActivity).sorted { $0.date < $1.date }
    let plan = messages.last { $0.activityTitle == "주문표" }
    let submission = messages.last { $0.activityTitle == "주문 제출" }
    let result = messages.last { $0.activityTitle == "체결 결과" }
    var activities = messages.filter { $0.activityTitle == "체결 결과" }.map {
      OrderActivity(id: $0.id, message: $0, plan: nil)
    }
    // A cancelled replacement must not hide the still-valid original plan.
    // Keep its cancelled history, without calling the plan submitted.
    if let plan, let submission, result == nil,
      !plan.orderPreviews.isEmpty, !submission.orderPreviews.isEmpty,
      (submission.allOrdersCancelled ?? submission.orderPreviews.allSatisfy({ $0.type.contains("취소") })),
      orderSignatures(plan) != orderSignatures(submission) {
      activities.append(OrderActivity(id: "cancelled-orders", message: submission, plan: nil))
      activities.append(OrderActivity(id: "daily-orders", message: plan, plan: plan))
    } else if let current = submission ?? plan {
      activities.append(OrderActivity(id: "daily-orders", message: current, plan: plan, result: result))
    }
    return activities.sorted { $0.message.date < $1.message.date }
  }

  private static func orderSignatures(_ message: ThreadMessage) -> [String] {
    message.orderPreviews.map {
      [$0.side, $0.name, $0.quantity, $0.price].joined(separator: "|")
    }.sorted()
  }
}

extension ThreadMessage {
  var orderPreviews: [OrderPreview] {
    guard title.contains("주문") || title.contains("체결"),
      let expression = try? NSRegularExpression(
        pattern:
          #"^-\s*(매수|매도)\s+(?:(\S+)\s+)?([\d,]+)주\s*@\s*([$₩][\d,.]+|시장가|가격 미정)\s*/\s*([$₩][\d,.]+|금액 미정)(?:\s+(.+))?"#
      )
    else { return [] }
    var rows: [OrderPreview] = []
    for line in body.components(separatedBy: .newlines).map({
      $0.trimmingCharacters(in: .whitespaces)
    }) {
      let source = line as NSString
      guard
        let match = expression.firstMatch(
          in: line, range: NSRange(location: 0, length: source.length))
      else { continue }
      func text(_ index: Int) -> String {
        let range = match.range(at: index)
        return range.location == NSNotFound ? "" : source.substring(with: range)
      }
      let rawPrice = text(4)
      let numericPrice = Double(rawPrice.dropFirst().replacingOccurrences(of: ",", with: ""))
      let unspecified = numericPrice.map { $0 <= 0 } ?? ["시장가", "가격 미정"].contains(rawPrice)
      let market = text(6).contains("MOC") || text(6).contains("시장가") || text(6).contains("MARKET")
      rows.append(
        OrderPreview(
          id: rows.count, side: text(1), name: text(2).isEmpty ? "SOXL" : text(2),
          quantity: text(3), price: unspecified ? (market || rawPrice == "시장가" ? "시장가" : "가격 미정") : rawPrice,
          amount: unspecified ? "금액 미정" : text(5), type: text(6)))
    }
    return rows
  }
}
