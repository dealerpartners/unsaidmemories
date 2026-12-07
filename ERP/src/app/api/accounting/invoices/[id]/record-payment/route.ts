import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, todayISO, openBalance, statusAfterPayment,
  nextDocNumber, postBalancedJournal, getAcctCustomerForCrm, customerArAccount, resolveBankAccount,
} from "@/lib/accountingServer";

const PAYMENT_METHODS = new Set([
  "cash", "check", "ach", "wire", "card", "bank_transfer",
  "direct_debit", "virtual_card", "payment_link", "other",
]);

/**
 * POST /api/accounting/invoices/[id]/record-payment — Payment Entry
 * (Frappe) against a Sales Invoice: a receipt (acct_ar_receipts) applied
 * to the invoice (acct_ar_receipt_applications) plus the balanced entry
 * Dr Bank / Cr A/R. The invoice status follows the money: partially_paid
 * until the balance hits zero, then paid. The applied amount is capped
 * at the open balance — an overpayment is rejected, not silently kept.
 *
 * Body: { amount, payment_method?, payment_date?, deposit_account_code?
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
  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .select("id, customer_id, invoice_number, invoice_date, total, amount_paid, amount_credited, deposit_paid, status, posted_journal_id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!invoice) return acctErr("NOT_FOUND", `No invoice ${id}`, 404);
  const inv = invoice as Record<string, unknown>;
  if (!inv.posted_journal_id || (inv.status !== "posted" && inv.status !== "partially_paid" && inv.status !== "open")) {
    return acctErr("VALIDATION", `Only a posted, unpaid invoice can take a payment (is ${inv.status})`, 409);
  }
  const balance = openBalance(inv as never);
  if (balance <= 0) return acctErr("VALIDATION", "Invoice is already fully paid", 409);
  if (amount > balance) {
    return acctErr("VALIDATION", `Amount ${amount} exceeds the open balance ${balance}`, 400);
  }

  // The invoice's customer_id is a CRM id; the GL accounts live on the
  // acct_customers row linked by external_customer_id.
  const acctCustomer = await getAcctCustomerForCrm(sb, String(inv.customer_id));
  const arAccount = await customerArAccount(sb, acctCustomer || {});
  // deposit_account_id is a bank-account FK (acct_bank_accounts), not a GL
  // id — resolve the bank account for the requested GL code first.
  let bank: Awaited<ReturnType<typeof resolveBankAccount>>;
  try {
    bank = await resolveBankAccount(sb, (body.deposit_account_code as string) || null);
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
  const receiptNumber = await nextDocNumber(sb, "acct_ar_receipts", "receipt_number", "RCP");

  const { data: receipt, error: rErr } = await sb
    .from("acct_ar_receipts")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      entity_id: (entity as { id: string }).id,
      customer_id: String(inv.customer_id),
      receipt_number: receiptNumber,
      receipt_date: paymentDate,
      currency: "USD",
      amount,
      payment_method: method,
      status: "posted",
      deposit_account_id: String(bank.bankAccount.id),
      reference,
    })
    .select("id")
    .single();
  if (rErr || !receipt) return acctErr("INTERNAL", rErr?.message || "receipt insert failed", 500);
  const receiptId = (receipt as { id: string }).id;

  let journalId: string;
  try {
    journalId = await postBalancedJournal(sb, {
      source: "customer_receipt",
      sourceId: receiptId,
      reference: reference || receiptNumber,
      memo: `Payment received ${receiptNumber} — Invoice ${inv.invoice_number}`,
      entryDate: paymentDate,
      lines: [
        { accountId: bank.glAccount.id, debit: amount, credit: 0, description: `Receipt ${receiptNumber}`, customerId: String(inv.customer_id) },
        { accountId: arAccount.id, debit: 0, credit: amount, description: `Applied to Invoice ${inv.invoice_number}`, customerId: String(inv.customer_id) },
      ],
      idempotencyKey: `invoice-payment:${id}:${receiptNumber}`,
    });
  } catch (e) {
    await sb.from("acct_ar_receipts").delete().eq("id", receiptId);
    return acctErr("POSTING_FAILED", e instanceof Error ? e.message : String(e), 422);
  }

  const { error: aErr } = await sb.from("acct_ar_receipt_applications").insert({
    receipt_id: receiptId,
    invoice_id: id,
    applied_amount: amount,
  });
  if (aErr) {
    // Journal + receipt stand (money moved); the application row is
    // bookkeeping — report it instead of pretending the payment failed.
    return acctErr("INTERNAL", "Payment posted but the application row failed: " + aErr.message, 500);
  }
  await sb.from("acct_ar_receipts").update({ posted_journal_id: journalId }).eq("id", receiptId);

  const newPaid = round2(Number(inv.amount_paid || 0) + amount);
  const newStatus = statusAfterPayment(
    Number(inv.total || 0), newPaid, Number(inv.amount_credited || 0), Number(inv.deposit_paid || 0),
  );
  await sb
    .from("acct_ar_invoices")
    .update({
      amount_paid: newPaid,
      status: newStatus,
      paid_at: newStatus === "paid" ? new Date().toISOString() : null,
    })
    .eq("id", id);

  return Response.json({
    data: {
      receiptId,
      receiptNumber,
      journalId,
      invoiceId: id,
      amount,
      amountPaid: newPaid,
      balanceDue: round2(balance - amount),
      status: newStatus,
    },
  }, { status: 201 });
}
