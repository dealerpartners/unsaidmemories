import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, round2, postBalancedJournal, getAcctCustomerForCrm, customerArAccount,
} from "@/lib/accountingServer";

/**
 * POST /api/accounting/invoices/[id]/submit — post a DRAFT Sales Invoice
 * to the general ledger: Dr 1100 Accounts Receivable / Cr Revenue (per
 * line revenue account). The invoice becomes "open" — that is the ledger
 * status for a posted, unpaid invoice (the acct_inv_status_chk
 * constraint has no "posted" value). Idempotent: a submitted invoice
 * returns its existing journal entry instead of double-posting.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();

  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .select("id, customer_id, invoice_number, invoice_date, total, status, posted_journal_id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!invoice) return acctErr("NOT_FOUND", `No invoice ${id}`, 404);
  const inv = invoice as Record<string, unknown>;
  if (inv.posted_journal_id) {
    return Response.json({ data: { id, status: inv.status, postedJournalId: inv.posted_journal_id, alreadyPosted: true } });
  }
  if (inv.status !== "draft") {
    return acctErr("VALIDATION", `Only a draft invoice can be submitted (is ${inv.status})`, 409);
  }

  // The invoice's customer_id is a CRM id; the GL accounts live on the
  // acct_customers row linked by external_customer_id.
  const acctCustomer = await getAcctCustomerForCrm(sb, String(inv.customer_id));
  const arAccount = await customerArAccount(sb, acctCustomer || {});

  const { data: lines } = await sb
    .from("acct_ar_invoice_lines")
    .select("line_subtotal, revenue_account_id, description")
    .eq("invoice_id", id)
    .order("line_no", { ascending: true });
  const lineRows = (lines || []) as Record<string, unknown>[];
  if (!lineRows.length) return acctErr("VALIDATION", "Invoice has no lines", 422);
  const total = round2(Number(inv.total || 0));
  const lineTotal = round2(lineRows.reduce((s, l) => s + Number(l.line_subtotal || 0), 0));
  if (total <= 0 || lineTotal <= 0) return acctErr("VALIDATION", "Invoice total must be positive", 422);

  // Credit revenue per account (lines sharing an account combine). Any
  // tax on the invoice credits Sales Tax Payable (live 2000) — never
  // revenue — so the entry stays balanced at the invoice total.
  const creditByAccount = new Map<string, number>();
  for (const l of lineRows) {
    const key = String(l.revenue_account_id);
    creditByAccount.set(key, round2((creditByAccount.get(key) || 0) + Number(l.line_subtotal || 0)));
  }
  const taxTotal = round2(total - lineTotal);
  let taxAccountId: string | null = null;
  if (taxTotal !== 0) {
    if (taxTotal < 0) return acctErr("VALIDATION", "Invoice total is less than its lines", 422);
    const { data: taxAcct } = await sb
      .from("acct_chart_of_accounts")
      .select("id")
      .eq("tenant_id", DEFAULT_TENANT_ID)
      .eq("code", "2000")
      .eq("is_active", true)
      .maybeSingle();
    if (!taxAcct) return acctErr("NO_TAX_ACCOUNT", "No 2000 Sales Tax Payable account — cannot post a taxed invoice", 422);
    taxAccountId = (taxAcct as { id: string }).id;
  }

  let journalId: string;
  try {
    journalId = await postBalancedJournal(sb, {
      source: "invoice",
      sourceId: id,
      reference: String(inv.invoice_number),
      memo: `Invoice ${inv.invoice_number}`,
      entryDate: String(inv.invoice_date),
      lines: [
        { accountId: arAccount.id, debit: total, credit: 0, description: `A/R — ${String(inv.invoice_number)}`, customerId: String(inv.customer_id) },
        ...[...creditByAccount.entries()].map(([accountId, credit]) => ({
          accountId, debit: 0, credit, description: `Revenue — ${String(inv.invoice_number)}`,
        })),
        ...(taxAccountId
          ? [{ accountId: taxAccountId, debit: 0, credit: taxTotal, description: `Sales tax — ${String(inv.invoice_number)}` }]
          : []),
      ],
      idempotencyKey: `invoice-submit:${id}`,
    });
  } catch (e) {
    return acctErr("POSTING_FAILED", e instanceof Error ? e.message : String(e), 422);
  }

  const { error: uErr } = await sb
    .from("acct_ar_invoices")
    .update({ status: "open", posted_journal_id: journalId })
    .eq("id", id);
  if (uErr) return acctErr("INTERNAL", uErr.message, 500);
  return Response.json({ data: { id, status: "open", postedJournalId: journalId } });
}
