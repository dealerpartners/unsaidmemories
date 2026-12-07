import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, round2, todayISO, openBalance, reverseJournalEntry,
} from "@/lib/accountingServer";

/**
 * POST /api/accounting/invoices/[id]/void — void a Sales Invoice.
 * Drafts void directly (nothing posted). A posted, unpaid invoice voids
 * by reversing its journal entry, so the GL nets to zero and the
 * reversal stays as the audit trail. An invoice with payments cannot
 * be voided — credit it instead. Idempotent: a void invoice returns
 * its current state.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .select("id, invoice_number, total, amount_paid, amount_credited, deposit_paid, status, posted_journal_id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!invoice) return acctErr("NOT_FOUND", `No invoice ${id}`, 404);
  const inv = invoice as Record<string, unknown>;
  if (inv.status === "void" || inv.status === "cancelled") {
    return Response.json({ data: { id, status: inv.status, alreadyVoid: true } });
  }
  if (inv.status === "draft") {
    const { error: uErr } = await sb
      .from("acct_ar_invoices")
      .update({ status: "void" })
      .eq("id", id);
    if (uErr) return acctErr("INTERNAL", uErr.message, 500);
    return Response.json({ data: { id, status: "void", reversalJournalId: null } });
  }
  if (round2(Number(inv.amount_paid || 0) + Number(inv.amount_credited || 0) + Number(inv.deposit_paid || 0)) > 0) {
    return acctErr(
      "VALIDATION",
      `Invoice ${inv.invoice_number} has payments applied — void is not allowed; issue a credit note instead`,
      409,
    );
  }
  if (openBalance(inv as never) <= 0) {
    return acctErr("VALIDATION", `Invoice ${inv.invoice_number} has no open balance to void`, 409);
  }
  const journalId = inv.posted_journal_id ? String(inv.posted_journal_id) : null;
  let reversalJournalId: string | null = null;
  if (journalId) {
    try {
      reversalJournalId = await reverseJournalEntry(
        sb,
        journalId,
        todayISO(),
        `Void invoice ${inv.invoice_number}`,
      );
    } catch (e) {
      return acctErr("REVERSAL_FAILED", e instanceof Error ? e.message : String(e), 422);
    }
  }
  const { error: uErr } = await sb
    .from("acct_ar_invoices")
    .update({ status: "void" })
    .eq("id", id);
  if (uErr) return acctErr("INTERNAL", uErr.message, 500);
  return Response.json({ data: { id, status: "void", reversalJournalId } });
}
