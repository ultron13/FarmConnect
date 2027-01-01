// Every sentence on the screen. Another language is another list like this one.

const english = {
  // The demo itself
  "demo.banner": "Demo: no real orders or payments.",
  "demo.time": "Demo time: {time}",
  "demo.skip": "Let time pass",
  "demo.skip.1": "1 hour", "demo.skip.12": "12 hours", "demo.skip.24": "1 day", "demo.skip.168": "7 days",
  "demo.change": "Change person",
  "demo.who": "Who are you in this demo?",
  "demo.who.why": "These people and farms are invented. Open a second browser to be the buyer and the farmer at once.",
  "role.customer": "Buys food", "role.farmer": "Sells food", "role.staff": "Settles disputes and money problems",

  "loading": "Loading…",
  "retry": "Try again", "more": "Show more", "done": "Finished", "open.empty": "Nothing is waiting.",
  "working": "One moment…",

  // Buying
  "tab.market": "Market", "tab.orders": "My orders", "tab.messages": "Messages",
  "market.empty": "Nothing is for sale yet. Be a farmer and list something.",
  "market.from": "{farm}, {suburb}",
  "market.harvested": "Harvested {date}",
  "market.left": "{count} left", "market.none": "Sold out",
  "market.add": "Add to basket", "market.add.named": "Add {name} to basket",
  "basket": "Your basket", "basket.total": "Total", "basket.less": "One less {name}", "basket.more": "One more {name}",
  "basket.note": "Collect at Mielieville Community Hall. No delivery charge and no other fees. The farmers in this demo charge no VAT.",
  "basket.remove": "Remove", "basket.remove.named": "Remove {name} from the basket", "basket.again": "Ask for the price again",
  "cancel.rule": "You can cancel free of charge until the farmer accepts, {left} more times in {days} days.",
  "cancel.none": "You have cancelled {most} paid orders in {days} days. You can only cancel a new one if the farmer is late.",
  "basket.order": "Order and pay {total}",
  "orders.empty": "You have not ordered anything yet.",
  "order.number": "Order {number}", "order.pay": "Pay {total}", "order.collect.at": "Collect at {name}, {address}",
  "order.extra.requested": "A payment could not be used for this order: it came too late, twice, or for another amount. It is being sent back.",
  "order.extra.sent": "A payment could not be used for this order: it came too late, twice, or for another amount. It has been sent back.",
  "order.extra.late": "A payment could not be used for this order. Sending it back is taking longer. Staff have been told, and we keep trying.",
  "payment.failed": "The payment did not go through. No money was taken. You can try again.",
  "payment.held": "The payment company took another amount than it should have. It did not pay for this order, and you will get it back.",
  "payment.waiting": "We are waiting to hear from the payment company.",
  "code": "Your collection code", "code.why": "Show it to the farmer only when you have your food.",

  // A part of an order
  "state.awaiting_payment": "Not paid yet", "state.paid": "Paid", "state.accepted": "Farmer accepted",
  "state.ready": "Ready to collect", "state.fulfilled": "Collected", "state.disputed": "Problem reported",
  "state.completed": "Finished", "state.cancelled": "Cancelled", "state.expired": "Ended without payment",
  "next.buyer.awaiting_payment": "Pay before {time}, or the order ends and the food goes back on sale.",
  "next.buyer.paid": "The farmer has until {time} to accept. If not, you get your money back.",
  "next.buyer.accepted": "The farmer has until {time} to get it ready. If not, you get your money back.",
  "next.buyer.ready": "Collect before {time}. After that the farmer is paid, because the food was kept for you.",
  "next.buyer.fulfilled": "Something wrong with it? Tell us before {time}.",
  "next.buyer.disputed": "Staff will decide. If nobody has by {time}, {default}.",
  "next.seller.paid": "Accept before {time}, or the buyer gets their money back.",
  "next.seller.accepted": "Have it ready at the pickup point before {time}, or the buyer gets their money back.",
  "next.seller.ready": "Ask for the buyer's code. If nobody comes by {time}, you are paid.",
  "next.seller.fulfilled": "You are paid after {time}, unless the buyer reports a problem.",
  "next.seller.disputed": "Tell us your side. Staff will decide. If nobody has by {time}, {default}.",
  "next.staff.disputed": "Decide before {time}. If nobody does, {default}.",
  "default.refund": "the buyer gets the money back", "default.pay": "the farmer is paid, because the code proved the handover",
  "refund.requested": "Your refund of {total} is on its way.", "refund.sent": "{total} was sent back.",
  "refund.late": "The refund of {total} is taking longer. Staff have been told, and we keep trying.",
  "refund.not_needed": "Your bank already gave you {total} back.",
  "dispute.said": "The buyer says: {reason}", "dispute.answered": "The farmer says: {answer}", "dispute.no.answer": "The farmer has not answered yet.",
  "dispute.proved": "The buyer's code proved the handover.", "dispute.urgent": "Urgent: half of the time to decide has passed.", "dispute.decided": "Decision: {reason}",
  "history": "What happened",

  "do.cancel": "Cancel", "do.cancel.sure": "Yes, cancel it", "do.back": "Go back",
  "do.cancel.ask": "Cancel this order? It cannot be undone.",
  "do.accept": "Accept", "do.ready": "It is ready to collect",
  "do.report": "Report a problem", "do.report.why": "What is wrong?", "do.report.send": "Send report",
  "do.collect": "Buyer's 6-digit code", "do.collect.send": "Hand over",
  "do.collect.proof": "Did the buyer take the food after all? Their code proves it.", "do.collect.prove": "Prove the handover",
  "do.answer.why": "What happened, as you saw it? You can send this once.", "do.answer.send": "Send your side",
  "do.decide.why": "Your reason. Both sides will read it.", "do.decide.refund_buyer": "Give the buyer the money back",
  "do.decide.pay_seller": "Pay the farmer",

  // Selling
  "tab.parts": "Orders", "tab.produce": "My produce", "tab.payouts": "My money",
  "parts.empty": "No orders yet.", "parts.share": "You get {share} after our {commission} commission.",
  "parts.share.staff": "The farmer would get {share}, after {commission} commission.",
  "produce.new": "List something new", "produce.empty": "You have nothing listed yet.",
  "produce.name": "What is it?", "produce.category": "Kind", "category.vegetables": "Vegetables", "category.fruit": "Fruit",
  "category.hen_eggs": "Hen's eggs", "produce.unit": "Sold per (for example: 5 kg crate)", "produce.price": "Price in rand",
  "produce.available": "How many?", "produce.harvested": "Harvested on", "produce.until": "Sell until",
  "produce.list": "Put it on sale", "produce.price.wrong": "Write the price like 80 or 80.50, from R1.",
  "produce.only": "Only whole raw produce and hen's eggs for now. Other food needs a check first.",
  "stock.count": "Number of {name} left", "stock.save": "Save", "stock.reason": "Counted again",
  "stock.pause": "Take off sale", "stock.resume": "Put back on sale", "stock.paused": "Not on sale",
  "payouts.empty": "Nothing has been paid out yet.", "payouts.of": "Order {number}",
  "payout.requested": "On its way", "payout.sent": "Paid out", "payout.late": "Delayed. Staff have been told, and we keep trying.",

  // Staff
  "tab.disputes": "Disputes", "tab.problems": "To do", "tab.money": "Money", "tab.system": "System",
  "disputes.empty": "There are no disputes.",
  "money.good": "The ledger adds up, and the payment company agrees.",
  "money.ledger.bad": "The ledger does not add up.", "money.provider.bad": "The payment company's list differs from ours. No farmer is paid until it is explained.",
  "money.accounts": "Where the money is", "money.entries": "Latest entries", 
  "money.check": "Compared with the payment company", "money.check.now": "Compare now", "money.never": "Not compared yet.",
  "money.checked": "Last compared {time}: {count} movements, and {underWay} still on their way to us.",
  "money.difference": "We have {ours}, they have {theirs}", "money.nothing": "nothing",
  "movement.payment": "A payment", "movement.reversal": "A payment taken back", "movement.refund": "A refund", "movement.payout": "A payout",
  "money.empty": "No money has moved yet.",
  "money.explain": "Plus is what we are owed, and minus what we owe or earned. Together they are zero.",
  "account.provider": "Held by the payment company", "account.provider_fee": "Kept by the payment company as its fee",
  "account.held": "Paid by buyers, order not finished", "account.refund_owed": "On its way back to buyers",
  "account.seller_owed": "On its way to farmers", "account.commission": "FarmConnect's commission",
  "account.chargeback": "Taken back by a buyer's bank",
  "entry.paid": "A buyer paid", "entry.refund_requested": "A refund began", "entry.refund_sent": "A refund was sent",
  "entry.settled": "An order finished", "entry.payout_sent": "A farmer was paid",
  "entry.reversed": "A bank took a payment back", "entry.restored": "A bank gave a payment back to us",
  "entry.refund_not_needed": "A refund was no longer needed",
  "problems.empty": "No money problem waits for you.",
  "problem": "Payment message", "problem.since": "Since {time}", "problem.reason": "What did you find out? It is kept with your name.",
  "problem.refund_late": "This refund failed several times. We keep trying.",
  "problem.payout_late": "This payout failed several times. We keep trying.",
  "problem.payment_held": "The payment company took another amount than we asked for. It goes back by itself after a while.",
  "problem.payment_other_currency": "This payment was not in rand. Settle it with the payment company.",
  "problem.payment_reversed": "The buyer's bank took this payment back. Nothing is paid out for this order until you decide.",
  "problem.message_for_unknown_payment": "A message came about a payment that we do not know.",
  "problem.message_with_wrong_amount": "A payment message named another amount than the payment company does when we ask.",
  "problem.do.try_again": "Try again now", "problem.do.give_back": "Give it back now", "problem.do.settled_outside": "It is settled",
  "problem.do.restored": "The bank gave it back to us", "problem.do.loss": "The money is lost", "problem.do.seen": "I have looked at it",
  "system.health": "Is it running?", "system.database.good": "The database answers.", "system.database.bad": "The database does not answer.",
  "system.jobs.good": "The jobs are being done.", "system.jobs.bad": "The jobs have stopped: orders do not end, and no money is sent.",
  "system.audit": "Who did what", "system.audit.why": "Decisions by staff, and what was refused. It cannot be changed.", "system.audit.empty": "Nothing yet.",
  "audit.role_refused": "Somebody asked for what their role may not do", "audit.code_locked": "Too many wrong collection codes",
  "audit.message_for_unknown_payment": "A message about an unknown payment", "audit.message_with_wrong_amount": "A message with another amount",
  "audit.staff_refund_buyer": "Dispute decided for the buyer", "audit.staff_pay_seller": "Dispute decided for the farmer",
  "audit.staff_try_again": "A transfer was tried again", "audit.staff_give_back": "A payment was given back",
  "audit.staff_settled_outside": "A payment was settled outside the system", "audit.staff_restored": "A taken-back payment was restored",
  "audit.staff_loss": "A taken-back payment was written off", "audit.staff_seen": "An alert was looked at",

  // The pretend payment company
  "pretend.title": "PretendPay", "pretend.why": "This page pretends to be a payment company. No money moves, and there is nowhere to type a card.",
  "pretend.amount": "To pay", "pretend.pay": "Pay", "pretend.decline": "Let the payment be declined",
  "pretend.more": "Try something that can go wrong",
  "pretend.pay_twice_told": "Pay, and tell FarmConnect twice", "pretend.pay_not_told": "Pay, and never tell FarmConnect",
  "pretend.paid": "Paid. FarmConnect will check this for itself.", "pretend.failed": "Declined. No money was taken.",
  "pretend.pay_less": "Pay one rand too little", "pretend.take_back": "Let the buyer's bank take it back",
  "pretend.give_again": "Let the bank give it to FarmConnect again", "pretend.reversed": "The buyer's bank took this payment back.",
  "pretend.back": "Back to FarmConnect",

  // Messages: stand in for SMS
  "messages.empty": "No messages yet.", "messages.why": "In the real product these would be SMS messages.",
  "notice.payment_confirmed.buyer": "We have your payment. The farmer has been asked to accept.",
  "notice.payment_confirmed.seller": "You have a new paid order. Please accept it.",
  "notice.not_paid_in_time.buyer": "Your order ended because it was not paid in time.",
  "notice.buyer_cancelled.seller": "The buyer cancelled.", "notice.buyer_gave_up.seller": "The buyer cancelled because it was late.",
  "notice.seller_cancelled.buyer": "The farmer cancelled. Your money is on its way back.",
  "notice.seller_accepted.buyer": "The farmer accepted. Your collection code is in your order.",
  "notice.seller_did_not_accept.buyer": "The farmer did not answer. Your money is on its way back.",
  "notice.seller_did_not_accept.seller": "An order was cancelled because you did not accept it in time.",
  "notice.seller_ready.buyer": "Your food is ready to collect.",
  "notice.seller_was_not_ready.buyer": "The farmer was not ready in time. Your money is on its way back.",
  "notice.seller_was_not_ready.seller": "An order was cancelled because it was not ready in time.",
  "notice.collected.buyer": "You collected your food. If something is wrong, report it in your order soon.",
  "notice.buyer_did_not_collect.buyer": "You did not collect your food, so the farmer has been paid.",
  "notice.buyer_did_not_collect.seller": "The buyer did not come. You are being paid.",
  "notice.buyer_reported.buyer": "We have your report. Staff will look at it.",
  "notice.buyer_reported.seller": "The buyer reported a problem. Staff will look at it.",
  "notice.decided_for_buyer.buyer": "The dispute is settled. Your money is on its way back.",
  "notice.decided_for_buyer.seller": "The dispute is settled. The buyer gets the money back.",
  "notice.decided_for_seller.buyer": "The dispute is settled. The farmer is paid.",
  "notice.decided_for_seller.seller": "The dispute is settled. You are being paid.",
  "notice.reminder_paid.seller": "Reminder: a paid order is waiting for you to accept it.",
  "notice.reminder_accepted.buyer": "Your order is running late. You may cancel it if you like.",
  "notice.reminder_accepted.seller": "Reminder: please get this order ready.",
  "notice.reminder_disputed.seller": "Reminder: staff will decide about a reported problem soon. Have you told us your side?",
  "notice.reminder_ready.buyer": "Reminder: your food is waiting. Your order says until when.",

  // What went wrong, whether money was taken, and what to do
  "error.no_connection": "No connection. We cannot tell whether that went through. Press again: nothing happens twice.",
  "error.went_wrong": "Something went wrong on our side. Please try again: nothing happens twice.",
  "error.try_later": "We cannot answer for a moment. Please try again: nothing happens twice.",
  "error.too_many": "That is a lot of questions. Please wait a minute.",
  "error.not_understood": "Please check what you filled in.",
  "error.not_found": "That is not here any more.",
  "error.not_allowed": "You may not do that.",
  "error.sign_in_first": "Please choose who you are.",
  "error.sold_out": "Somebody was faster: there is not enough left. Nothing was ordered and no money was taken.",
  "error.price_changed": "The price has changed. Nothing was ordered. Please look at the new total.",
  "error.key_used_before": "The basket changed while ordering. Look at My orders before you order again.",
  "error.key_missing": "Please load the page again.",
  "error.not_possible_now": "That is no longer possible: something else happened first.",
  "error.not_payable": "This order can no longer be paid. No money was taken.",
  "error.signature_wrong": "This message was not signed by the payment company.",
  "error.provider_unreachable": "The payment company does not answer. No money was taken. Please try again.",
  "error.payment_held": "The payment company took another amount. You will get it back. Please order again after that.",
  "error.provider_says_otherwise": "The payment company says that the bank still has the money.",
  "error.cancel_limit": "You have cancelled as often as is free. This order can be cancelled only if the farmer is late.",
  "error.code_wrong": "That code is not right. Ask the buyer to show it again.",
  "error.code_locked": "Too many wrong codes. Wait 15 minutes, and then try again.",
  "error.stock_changed": "Somebody bought some while you were counting. Please look at the new number.",
  "error.harvest_in_future": "The harvest date has not come yet.",
  "error.sell_until_too_late": "That is too long after the harvest for this kind of food.",
  "error.needs_a_check": "That food needs a check first. For now only whole raw produce and hen's eggs can be listed.",
  "error.sell_until_passed": "The last day to sell has already passed.",
};

export type Key = keyof typeof english;

export function t(key: Key, values: Record<string, string | number> = {}): string {
  return english[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
}
/** For keys that the server sends: a new one must not break an old page. */
export const known = (key: string): key is Key => key in english;

const TIME_ZONE = "Africa/Johannesburg";
const moment = new Intl.DateTimeFormat("en-ZA", { timeZone: TIME_ZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-ZA", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
export const atTime = (iso: string): string => moment.format(new Date(iso));
export const onDay = (date: string): string => day.format(new Date(`${date}T00:00:00Z`));

/** R1 234.50, without ever making a fraction of the cents. */
export function rand(cents: number): string {
  const whole = String(Math.trunc(Math.abs(cents) / 100)).replace(/\B(?=(\d{3})+$)/g, "\u00a0");
  return `${cents < 0 ? "−" : ""}R${whole}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
}
/** "80" or "80.50" in cents. Anything else: null. */
export function centsOf(text: string): number | null {
  const [, whole, part] = text.trim().match(/^R?\s*(\d{1,5})(?:[.,](\d{2}))?$/i) ?? [];
  return whole ? Number(whole) * 100 + Number(part ?? 0) : null;
}
