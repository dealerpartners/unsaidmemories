import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, round2, postBalancedJournal, getVendor, vendorApAccount,
} from "@/lib/accountingServer";

/**
 * POST /api/accounting/bills/[id]/submit — post a DRAFT Purchase Invoice
 * to the general ledger: Dr Expense (per line) / Cr 2050 Accounts Payable.
 * Tax on the bill is treated as part of cost and lands on the largest
 * expense line, so debits equal the bill total. The bill becomes "open"
 * — the ledger status for a posted, unpaid bill (the acct_bill_status_chk
 * constraint has no "posted" value). Idempotent: a submitted bill
 * returns its existing journal entry instead of double-posting.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();

  const { data: bill, error } = await sb
    .from("acct_ap_bills")
    .select("id, vendor_id, bill_number, bill_date, subtotal, tax_total, total, status, posted_journal_id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!bill) return acctErr("NOT_FOUND", `No bill ${id}`, 404);
  const b = bill as Record<string, unknown>;
  if (b.posted_journal_id) {
    return Response.json({ data: { id, status: b.status, postedJournalId: b.posted_journal_id, alreadyPosted: true } });
  }
  if (b.status !== "draft") {
    return acctErr("VALIDATION", `Only a draft bill can be submitted (is ${b.status})`, 409);
  }

  const vendor = await getVendor(sb, String(b.vendor_id));
  if (!vendor) return acctErr("VALIDATION", `Vendor ${b.vendor_id} no longer exists`, 422);
  const apAccount = await vendorApAccount(sb, vendor);

  const { data: lines } = await sb
    .from("acct_ap_bill_lines")
    .select("line_subtotal, expense_account_id, description")
    .eq("bill_id", id)
    .order("line_no", { ascending: true });
  const lineRows = (lines || []) as Record<string, unknown>[];
  if (!lineRows.length) return acctErr("VALIDATION", "Bill has no lines", 422);
  const total = round2(Number(b.total || 0));
  const lineTotal = round2(lineRows.reduce((s, l) => s + Number(l.line_subtotal || 0), 0));
  if (total <= 0 || lineTotal <= 0) return acctErr("VALIDATION", "Bill total must be positive", 422);

  const debitByAccount = new Map<string, number>();
  for (const l of lineRows) {
    const key = String(l.expense_account_id);
    debitByAccount.set(key, round2((debitByAccount.get(key) || 0) + Number(l.line_subtotal || 0)));
  }
  const taxTotal = round2(total - lineTotal);
  if (taxTotal < 0) return acctErr("VALIDATION", "Bill total is less than its lines", 422);
  if (taxTotal > 0) {
    // Tax is part of the cost of the goods: fold it into the largest line.
    const biggest = [...debitByAccount.entries()].sort((a, z) => z[1] - a[1])[0];
    debitByAccount.set(biggest[0], round2(biggest[1] + taxTotal));
  }

  let journalId: string;
  try {
    journalId = await postBalancedJournal(sb, {
      source: "vendor_bill",
      sourceId: id,
      reference: String(b.bill_number),
      memo: `Bill ${b.bill_number}`,
      entryDate: String(b.bill_date),
      lines: [
        ...[...debitByAccount.entries()].map(([accountId, debit]) => ({
          accountId, debit, credit: 0, description: `Expense — ${String(b.bill_number)}`,
        })),
        { accountId: apAccount.id, debit: 0, credit: total, description: `A/P — ${String(b.bill_number)}`, vendorId: String(b.vendor_id) },
      ],
      idempotencyKey: `bill-submit:${id}`,
    });
  } catch (e) {
    return acctErr("POSTING_FAILED", e instanceof Error ? e.message : String(e), 422);
  }

  const { error: uErr } = await sb
    .from("acct_ap_bills")
    .update({ status: "open", posted_journal_id: journalId })
    .eq("id", id);
  if (uErr) return acctErr("INTERNAL", uErr.message, 500);
  return Response.json({ data: { id, status: "open", postedJournalId: journalId } });
}
