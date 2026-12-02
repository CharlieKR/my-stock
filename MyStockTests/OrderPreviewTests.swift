import Testing

@testable import MyStockCore

@Test func marketOrdersKeepQuantityAndPendingAmountAcrossPlansSubmissionsAndFills() {
  let plan = ThreadMessage(id:"plan",text:
    "주문표 생성\n- 매도 SOXL 146주 @ 시장가 / 금액 미정 시장가(MOC) · 예정",date:"")
  let submission = ThreadMessage(id:"execution",text:
    "주문 제출\n- 매도 SOXL 146주 @ 시장가 / 금액 미정 시장가(MOC) · 제출 완료",date:"")
  #expect(plan.orderPreviews.count == 1)
  #expect(plan.orderPreviews.first?.quantity == "146")
  #expect(plan.orderPreviews.first?.quantityPriceLabel == "146주 · 시장가")
  #expect(plan.orderPreviews.first?.amount == "금액 미정")
  #expect(OrderActivity.timeline([submission]).first?.submissionStatus == "완료")
  let result = ThreadMessage(id:"result",text:
    "체결 결과\n- 매도 SOXL 146주 @ $87.5 / $12,775 시장가(MOC) · 체결 완료",date:"")
  #expect(result.orderPreviews.first?.price == "$87.5")
  #expect(result.orderPreviews.first?.amount == "$12,775")
  #expect(result.orderPreviews.first?.quantityPriceLabel == "146주 × $87.5")
  #expect(result.orderPreviews.first?.isUnfilled == false)
}

@Test func cachedZeroPricesAndUnknownLimitsNeverShowZeroDollarOrders() {
  let message = ThreadMessage(id:"cached",text:
    "주문표 생성\n- 매도 SOXL 146주 @ $0 / $0 시장가(MOC) · 예정\n- 매수 SOXL 24주 @ $0 / $0 LOC · 예정\n- 매수 SOXL 2주 @ 가격 미정 / 금액 미정 제출 대기\n- 매도 SOXL 3주 @ 시장가 / 금액 미정 시장가(MOC) · 미체결",date:"")
  #expect(message.orderPreviews.map(\.price) == ["시장가", "가격 미정", "가격 미정", "시장가"])
  #expect(message.orderPreviews.allSatisfy { $0.amount == "금액 미정" })
  #expect(message.orderPreviews.last?.isUnfilled == true)
}

@Test func parsesWonOrdersAndKeepsQuantities() {
  let message = ThreadMessage(
    id: "1",
    text:
      ":clipboard: *주문표* 2026-09-18\n- 매수 KODEX 2,580주 @ ₩10,500 / ₩27,090,000\n- 매도 ACE 1,026주 @ ₩10,960 / ₩11,244,960",
    date: "")
  #expect(message.orderPreviews.count == 2)
  #expect(message.orderPreviews[0].quantity == "2,580")
  #expect(message.orderPreviews[1].amount == "₩11,244,960")
}

@Test func parsesDatabaseOrderPlans() {
  let message = ThreadMessage(
    id: "plan",
    text: "주문 계획 · ls_main\n- 매수 KODEX 2,141주 @ ₩12,660 / ₩27,105,060 LOC\n제출 전 계획입니다.",
    date: "2026-09-18T07:30:20Z")
  #expect(message.orderPreviews.count == 1)
  #expect(message.orderPreviews[0].side == "매수")
  #expect(message.orderPreviews[0].name == "KODEX")
  #expect(message.orderPreviews[0].amount == "₩27,105,060")
  #expect(message.orderPreviews[0].type == "LOC")
}

@Test func parsesOrderStatusAfterOrderType() {
  let message = ThreadMessage(
    id: "submitted",
    text: "주문 제출\n- 매도 ACE 1,026주 @ ₩10,960 / ₩11,244,960 LOC · 제출 완료",
    date: "2026-09-21T00:01:00Z")
  #expect(message.orderPreviews[0].type == "LOC · 제출 완료")
  #expect(!message.orderPreviews[0].isUnfilled)
}

@Test func marksOnlyFailedFillStatesAsUnfilled() {
  let result = ThreadMessage(
    id: "result",
    text:
      "체결 결과\n- 매수 SOXL 10주 @ $100 / $1,000 LOC · 체결 완료\n- 매도 SOXL 5주 @ $110 / $550 LOC · 미체결",
    date: "")
  #expect(!result.orderPreviews[0].isUnfilled)
  #expect(result.orderPreviews[1].isUnfilled)
}
@Test func settlementMarksOnlyTheUnexecutedQuantityAndConfirmedNonTrades() {
  let message = ThreadMessage(id: "settled-fills", text: """
    체결 결과
    - 매도 KODEX 40주 @ ₩4,935 / ₩197,400 지정가 · 체결 완료
    미체결/거부
    - 매도 KODEX 60주 @ ₩4,745 / ₩284,700 LOC · 미체결
    - 매도 ACE 3주 @ ₩8,000 / ₩24,000 LOC · 미전송 · 상한가 초과
    - 매도 KODEX 4주 @ ₩4,500 / ₩18,000 LOC · 미전송 · LS 잔고 조회 제한
    - 매수 KODEX 1주 @ ₩4,745 / ₩4,745 LOC · 거부 · 기본예탁금 부족
    - 매도 ACE 1주 @ ₩5,000 / ₩5,000 LOC · 취소
    - 매도 ACE 2주 @ ₩5,000 / ₩10,000 LOC · 접수 확인 필요 · 재전송 보류
    """, date: "")
  let rows = OrderActivity.timeline([message])[0].orders
  #expect(rows.map(\.isUnfilled) == [false, true, true, true, true, true, false])
}

@Test func showsActualFillMethodsWithoutMarkingSuccessfulExecutionsUnfilled() {
  let result = ThreadMessage(id: "fills", text:
    "체결 결과\n- 매수 SOXL 4주 @ $100 / $400 지정가 · 체결 완료\n- 매수 SOXL 6주 @ $110 / $660 LOC · 체결 완료\n- 매도 SOXL 2주 @ $120 / $240 시장가 · 체결 완료", date: "")
  #expect(result.orderPreviews.map(\.type) == ["지정가 · 체결 완료", "LOC · 체결 완료", "시장가 · 체결 완료"])
  #expect(result.orderPreviews.map(\.quantity) == ["4", "6", "2"])
  #expect(!result.orderPreviews.contains { $0.isUnfilled })
}
@Test func parsesStrategyHeadingsAndOrderTypes() {
  let message = ThreadMessage(
    id: "2",
    text: "주문표\n동파\n- 매도 15주 @ $166.26 / $2,493.90 LOC\nTide\n- 매수 80주 @ $108.41 / $8,672.80 LOC",
    date: "")
  #expect(message.orderPreviews[0].name == "SOXL")
  #expect(message.orderPreviews[1].name == "SOXL")
  #expect(message.orderPreviews[1].type == "LOC")
}

@Test func keepsOnlyOrderLifecycleMessagesForTheTimeline() {
  let settlement = ThreadMessage(
    id: "settled", text: "정산 완료\n자산 : 총 ₩173,660,462", date: "2026-09-18T07:00:00Z")
  let comparison = ThreadMessage(
    id: "comparison", text: "전략비교\n결론: 동일", date: "2026-09-18T06:00:00Z")
  let result = ThreadMessage(
    id: "result", text: "주문결과\n- 매도 SOXL 15주 @ $166.26 / $2,493.90 LOC · 미체결",
    date: "2026-09-18T06:50:00Z")
  #expect(!settlement.isOrderActivity)
  #expect(!comparison.isOrderActivity)
  #expect(result.isOrderActivity)
  #expect(result.activityTitle == "체결 결과")
}

@Test func submissionSummaryKeepsSubmittedAndRejectedCounts() {
  let message = ThreadMessage(
    id: "execution", text: "주문 제출\n제출 2건 · 거부 2건", date: "2026-09-18T06:00:00Z")
  #expect(message.activityStatus == "제출 2건 · 거부 2건")
}

@Test func orderCardAdvancesFromPlanToSubmissionWithoutDuplicatingRows() {
  let plan = ThreadMessage(
    id: "plan", text: "주문표 생성\n- 매수 KODEX 10주 @ ₩10,000 / ₩100,000 LOC · 예정",
    date: "2026-09-18T00:00:00Z")
  let submission = ThreadMessage(
    id: "execution", text: "주문 제출\n- 매수 KODEX 8주 @ ₩10,000 / ₩80,000 LOC · 제출 완료",
    date: "2026-09-18T00:10:00Z")
  let planned = OrderActivity.timeline([plan])
  let submitted = OrderActivity.timeline([submission, plan])
  #expect(planned.count == 1)
  #expect(planned[0].message.activityTitle == "주문표")
  #expect(planned[0].orders[0].type == "LOC · 예정")
  #expect(submitted.count == 1)
  #expect(submitted[0].id == planned[0].id)
  #expect(submitted[0].message.activityTitle == "주문 제출")
  #expect(submitted[0].message.date == submission.date)
  #expect(submitted[0].orders.count == 1)
  #expect(submitted[0].orders[0].quantity == "8")
  #expect(submitted[0].orders[0].type == "LOC · 제출 완료")
}

@Test func historicalSubmissionRetainsPlanAndRejectionCountsWithoutInventingRowStatus() {
  let plan = ThreadMessage(
    id: "plan", text: "주문표 생성\n- 매수 SOXL 10주 @ $100 / $1,000 LOC · 예정",
    date: "2026-09-18T00:00:00Z")
  let submission = ThreadMessage(
    id: "execution", text: "주문 제출\n제출 0건 · 거부 1건", date: "2026-09-18T00:10:00Z")
  let result = ThreadMessage(
    id: "result", text: "체결 결과\n- 매수 SOXL 10주 @ $100 / $1,000 LOC · 미체결",
    date: "2026-09-18T06:00:00Z")
  let activities = OrderActivity.timeline([result, submission, plan])
  #expect(activities.count == 2)
  #expect(activities[0].showsSubmissionSummary)
  #expect(activities[0].message.activityStatus == "제출 0건 · 거부 1건")
  #expect(activities[0].orders[0].amount == "$1,000")
  #expect(activities[0].orders[0].type == "LOC")
  #expect(activities[1].message.activityTitle == "체결 결과")
  #expect(activities[1].orders[0].isUnfilled)
}

@Test func submissionCanBeShownWithoutAnEarlierPlan() {
  let submission = ThreadMessage(
    id: "execution", text: "주문 제출\n제출 2건", date: "2026-09-18T00:10:00Z")
  let activities = OrderActivity.timeline([submission])
  #expect(activities.count == 1)
  #expect(activities[0].showsSubmissionSummary)
  #expect(activities[0].orders.isEmpty)
  #expect(activities[0].message.activityTitle == "주문 제출")
}

@Test(arguments: [
  ("제출 완료", "완료"),
  ("제출 0건 · 거부 1건", "제출 0건 · 거부 1건"),
  ("- 매수 SOXL 10주 @ $100 / $1,000 LOC · 제출 완료", "완료"),
  ("- 매수 SOXL 10주 @ $100 / $1,000 LOC · 거부", "확인 필요"),
  ("- 매수 SOXL 10주 @ $100 / $1,000 LOC · 예정", "확인 대기"),
  ("- 매수 SOXL 10주 @ $100 / $1,000 미제출", "미제출"),
])
func submissionHeaderDoesNotTreatRejectedOrPendingOrdersAsComplete(body: String, expected: String) {
  let message = ThreadMessage(id: "execution", text: "주문 제출\n" + body, date: "")
  let activity = OrderActivity(id: "orders", message: message, plan: nil)
  #expect(activity.submissionStatus == expected)
}

@Test func submissionWithCancelledRowsIsCompleteAfterFillResult() {
  let submission = ThreadMessage(
    id: "execution",
    text: "주문 제출\n- 매도 KODEX 2,127주 @ ₩11,590 / ₩24,651,930 LOC · 체결 완료\n- 매수 KODEX 2,464주 @ ₩11,540 / ₩28,434,560 LOC · 취소",
    date: "2026-09-23T06:25:16Z")
  let result = ThreadMessage(
    id: "result",
    text: "체결 결과\n- 매도 KODEX 2,127주 @ ₩11,865 / ₩25,236,855 LOC · 체결 완료\n\n미체결/거부\n- 매수 KODEX 2,464주 @ ₩11,540 / ₩28,434,560 LOC · 취소",
    date: "2026-09-23T07:26:25Z")
  let pending = OrderActivity.timeline([submission])
  #expect(pending[0].submissionStatus == "일부 취소")
  let finished = OrderActivity.timeline([submission, result])
  #expect(finished[0].submissionStatus == "완료")
  #expect(finished[0].orders[1].isUnfilled)
  #expect(finished[1].message.activityTitle == "체결 결과")

  let cancelledOnly = ThreadMessage(
    id: "cancelled", text: "주문 제출\n- 매수 KODEX 10주 @ ₩10,000 / ₩100,000 LOC · 취소",
    date: submission.date)
  #expect(OrderActivity.timeline([cancelledOnly, result])[0].submissionStatus == "완료")
}

@Test func cancelledSubmissionsAreKnownOutcomesBeforeSettlement() {
  let cancelled = ThreadMessage(id:"cancelled",text:
    "주문 제출\n- 매도 SOXL 49주 @ $170 / $8,330 취소",date:"")
  let activity = OrderActivity.timeline([cancelled])[0]
  #expect(activity.submissionStatus == "취소")
  #expect(activity.orders[0].isUnfilled)
  let partial = ThreadMessage(id:"partial",text:
    cancelled.text + "\n- 매수 SOXL 2주 @ $150 / $300 제출 완료",date:"")
  #expect(OrderActivity.timeline([partial])[0].submissionStatus == "일부 취소")
}

@Test func cancelledReplacementKeepsOriginalPlanVisibleWithoutClaimingSubmission() {
  let plan = ThreadMessage(id: "plan", text:
    "주문표 생성\n- 매도 SOXL 15주 @ $166.26 / $2,493.90 LOC · 예정", date: "2026-10-02T07:00:00Z")
  let cancelled = ThreadMessage(id: "execution", text:
    "주문 제출\n- 매도 SOXL 15주 @ $170 / $2,550 취소", date: "2026-10-02T14:27:44Z")
  let activities = OrderActivity.timeline([cancelled, plan])
  #expect(activities.count == 2)
  #expect(activities[0].message.activityTitle == "주문표")
  #expect(activities[0].submissionStatus == nil)
  #expect(activities[0].orders[0].price == "$166.26")
  #expect(activities[1].submissionStatus == "취소")

  let registered = ThreadMessage(id: "registered", text:
    "주문 제출\n- 매도 SOXL 15주 @ $170 / $2,550 제출 완료", date: cancelled.date,
    allOrdersCancelled: true)
  let separateRegistration = OrderActivity.timeline([plan, registered])
  #expect(separateRegistration.count == 2)
  #expect(separateRegistration[0].message.activityTitle == "주문표")
  #expect(separateRegistration[1].submissionStatus == "완료")
  #expect(!separateRegistration[1].orders[0].isUnfilled)

  let matchingPlan = ThreadMessage(id: "same-plan", text:
    "주문표 생성\n- 매도 SOXL 15주 @ $170 / $2,550 LOC · 예정", date: plan.date)
  #expect(OrderActivity.timeline([matchingPlan, cancelled]).count == 1)
  let submitted = ThreadMessage(id: "submitted", text:
    "주문 제출\n- 매도 SOXL 15주 @ $166.26 / $2,493.90 LOC · 제출 완료", date: cancelled.date)
  #expect(OrderActivity.timeline([plan, submitted]).count == 1)
  let result = ThreadMessage(id: "result", text: "체결 결과\n체결 없음", date: "2026-10-02T20:00:00Z")
  #expect(OrderActivity.timeline([plan, cancelled, result]).count == 2)
}
