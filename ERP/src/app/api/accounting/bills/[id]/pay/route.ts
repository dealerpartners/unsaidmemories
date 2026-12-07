import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, todayISO, openBalance, statusAfterPayment,
  nextDocNumber, postBalancedJournal, getVendor, vendorApAccount, resolveBankAccount,
} from "@/lib/accountingServer";

const PAYMENT_METHODS = new Set([
  "cash", "check", "ach", "wire", "card", "bank_transfer",
  "direct_debit", "virtual_card", "payment_link", "other",
]);

/**
 * POST /api/accounting/bills/[id]/pay — Payment Entry (Frappe) against a
 * Purchase Invoice: a payment (acct_ap_payments) applied to the bill
 * (acct_ap_payment_applications) plus the balanced entry Dr 2050 A/P /
 * Cr Bank. The bill status follows the money: partially_paid until the
 * balance hits zero, then paid. The amount is capped at the open balance.
 *
 * Body: { amount, payment_method?, payment_date?, cash_account_code?
 *         (GL code of the bank account — default: the operating checking
 *         account), reference? }
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const amount = round2(Number(body.amount || 0));
  if (amount <= 0) return acctErr("VALIDATION", "amount must be positive", 400);
  const method = String(body.payment_method || "bank_transfer");
  if (!PAYMENT_METHODS.has(method)) {
    return acctErr("VALIDATION", `payment_method must be one of ${[...PAYMENT_METHODS].join(", ")}`, 400);
  }

  const sb = supabaseAdmin();
  const { data: bill, error } = await sb
    .from("acct_ap_bills")
    .select("id, vendor_id, bill_number, bill_date, total, amount_paid, amount_credited, status, posted_journal_id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!bill) return acctErr("NOT_FOUND", `No bill ${id}`, 404);
  const b = bill as Record<string, unknown>;
  if (!b.posted_journal_id || (b.status !== "posted" && b.status !== "partially_paid" && b.status !== "open")) {
    return acctErr("VALIDATION", `Only a posted, unpaid bill can be paid (is ${b.status})`, 409);
  }
  const balance = openBalance({ ...b, deposit_paid: 0 } as never);
  if (balance <= 0) return acctErr("VALIDATION", "Bill is already fully paid", 409);
  if (amount > balance) {
    return acctErr("VALIDATION", `Amount ${amount} exceeds the open balance ${balance}`, 400);
  }

  const vendor = await getVendor(sb, String(b.vendor_id));
  if (!vendor) return acctErr("VALIDATION", `Vendor ${b.vendor_id} no longer exists`, 422);
  const apAccount = await vendorApAccount(sb, vendor);
  // cash_account_id is a bank-account FK (acct_bank_accounts), not a GL
  // id — resolve the bank account for the requested GL code first.
  let bank: Awaited<ReturnType<typeof resolveBankAccount>>;
  try {
    bank = await resolveBankAccount(sb, (body.cash_account_code as string) || null);
  } catch (e) {
    return acctErr("VALIDATION", e instanceof Error ? e.message : String(e), 422);
  }

  const { data: entity } = await sb
    .from("acct_entities")
    .select("id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!entity) return acctErr("NO_ENTITY", "No accounting entity exists for this tenant — seed the books first", 422);

  const paymentDate = String(body.payment_date || todayISO());
  const reference = String(body.reference || "") || null;
  const paymentNumber = await nextDocNumber(sb, "acct_ap_payments", "payment_number", "PMT");

  const { data: payment, error: pErr } = await sb
    .from("acct_ap_payments")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      entity_id: (entity as { id: string }).id,
      vendor_id: String(b.vendor_id),
      payment_number: paymentNumber,
      payment_date: paymentDate,
      currency: "USD",
      amount,
      payment_method: method,
      status: "posted",
      cash_account_id: String(bank.bankAccount.id),
      reference,
    })
    .select("id")
    .single();
  if (pErr || !payment) return acctErr("INTERNAL", pErr?.message || "payment insert failed", 500);
  const paymentId = (payment as { id: string }).id;

  let journalId: string;
  try {
    journalId = await postBalancedJournal(sb, {
      source: "vendor_payment",
      sourceId: paymentId,
      reference: reference || paymentNumber,
      memo: `Bill payment ${paymentNumber} — Bill ${b.bill_number}`,
      entryDate: paymentDate,
      lines: [
        { accountId: apAccount.id, debit: amount, credit: 0, description: `A/P — ${String(b.bill_number)}`, vendorId: String(b.vendor_id) },
        { accountId: bank.glAccount.id, debit: 0, credit: amount, description: `Payment ${paymentNumber}` },
      ],
      idempotencyKey: `bill-pay:${id}:${paymentNumber}`,
    });
  } catch (e) {
    await sb.from("acct_ap_payments").delete().eq("id", paymentId);
    return acctErr("POSTING_FAILED", e instanceof Error ? e.message : String(e), 422);
  }

  const { error: aErr } = await sb.from("acct_ap_payment_applications").insert({
    payment_id: paymentId,
    bill_id: id,
    applied_amount: amount,
  });
  if (aErr) {
    return acctErr("INTERNAL", "Payment posted but the application row failed: " + aErr.message, 500);
  }
  await sb.from("acct_ap_payments").update({ posted_journal_id: journalId }).eq("id", paymentId);

  const newPaid = round2(Number(b.amount_paid || 0) + amount);
  const newStatus = statusAfterPayment(
    Number(b.total || 0), newPaid, Number(b.amount_credited || 0), 0,
  );
  await sb
    .from("acct_ap_bills")
    .update({ amount_paid: newPaid, status: newStatus })
    .eq("id", id);

  return Response.json({
    data: {
      paymentId,
      paymentNumber,
      journalId,
      billId: id,
      amount,
      amountPaid: newPaid,
      balanceDue: round2(balance - amount),
      status: newStatus,
    },
  }, { status: 201 });
}
