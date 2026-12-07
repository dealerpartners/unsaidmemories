import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, postBalancedJournal,
} from "@/lib/accountingServer";

/**
 * Journal Entry (Frappe DocType) → acct_journal_entries + acct_journal_lines.
 *
 * GET /api/accounting/journal-entries?status=&from=&to=&account_id= —
 * newest first; account_id filters to entries touching that account.
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const accountId = searchParams.get("account_id");
  const source = searchParams.get("source");

  let query = sb
    .from("acct_journal_entries")
    .select("id, entry_no, entry_date, posting_date, source, source_id, reference, memo, currency, total_debit, total_credit, status, reversal_of_id, created_at")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("posting_date", { ascending: false })
    .order("entry_no", { ascending: false })
    .limit(200);
  if (status) query = query.eq("status", status);
  if (source) query = query.eq("source", source);
  if (from) query = query.gte("posting_date", from);
  if (to) query = query.lte("posting_date", to);
  if (accountId) {
    const { data: lines } = await sb
      .from("acct_journal_lines")
      .select("journal_entry_id")
      .eq("tenant_id", DEFAULT_TENANT_ID)
      .eq("account_id", accountId);
    const ids = [...new Set(((lines || []) as Record<string, unknown>[]).map((l) => String(l.journal_entry_id)))];
    if (!ids.length) return Response.json({ data: [], meta: { total: 0 } });
    query = query.in("id", ids);
  }

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];

  // Attach the lines so the list can render debits/credits per entry.
  const entryIds = rows.map((r) => String(r.id));
  const linesByEntry = new Map<string, Record<string, unknown>[]>();
  if (entryIds.length) {
    const { data: lines } = await sb
      .from("acct_journal_lines")
      .select("journal_entry_id, line_no, account_id, description, debit, credit")
      .eq("tenant_id", DEFAULT_TENANT_ID)
      .in("journal_entry_id", entryIds)
      .order("line_no", { ascending: true });
    for (const l of (lines || []) as Record<string, unknown>[]) {
      const key = String(l.journal_entry_id);
      if (!linesByEntry.has(key)) linesByEntry.set(key, []);
      linesByEntry.get(key)!.push(l);
    }
    const acctIds = [...new Set(((lines || []) as Record<string, unknown>[]).map((l) => String(l.account_id)))];
    const { data: accts } = acctIds.length
      ? await sb.from("acct_chart_of_accounts").select("id, code, name").eq("tenant_id", DEFAULT_TENANT_ID).in("id", acctIds)
      : { data: [] };
    const acctById = new Map(((accts || []) as Record<string, unknown>[]).map((a) => [String(a.id), a]));
    for (const list of linesByEntry.values()) {
      for (const l of list) {
        const a = acctById.get(String(l.account_id)) as Record<string, unknown> | undefined;
        l.accountCode = a?.code || null;
        l.accountName = a?.name || null;
      }
    }
  }

  return Response.json({
    data: rows.map((r) => ({ ...r, lines: linesByEntry.get(String(r.id)) || [] })),
    meta: {
      total: rows.length,
      totalDebit: round2(rows.reduce((s, r) => s + Number(r.total_debit || 0), 0)),
      totalCredit: round2(rows.reduce((s, r) => s + Number(r.total_credit || 0), 0)),
    },
  });
}

/**
 * POST /api/accounting/journal-entries — create + post a manual Journal
 * Entry. Debits MUST equal credits (checked here and by the database);
 * a line carries exactly one side. Accounts are given by code.
 *
 * Body: { entry_date?, reference?, memo, lines: [{ account_code,
 *         debit?, credit?, description? }] }
 */
export async function POST(req: NextRequest) {
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const memo = String(body.memo || "").trim();
  if (!memo) return acctErr("VALIDATION", "memo is required", 400);
  const lines = body.lines as { account_code?: string; debit?: number; credit?: number; description?: string }[] | undefined;
  if (!Array.isArray(lines) || lines.length < 2) {
    return acctErr("VALIDATION", "A journal entry needs at least 2 lines", 400);
  }
  for (const [i, l] of lines.entries()) {
    if (!l.account_code) return acctErr("VALIDATION", `lines[${i}].account_code is required`, 400);
  }

  const sb = supabaseAdmin();
  let journalId: string;
  try {
    journalId = await postBalancedJournal(sb, {
      source: "manual",
      reference: (body.reference as string) || null,
      memo,
      entryDate: String(body.entry_date || new Date().toISOString().slice(0, 10)),
      lines: lines.map((l) => ({
        accountCode: String(l.account_code),
        debit: round2(Number(l.debit || 0)),
        credit: round2(Number(l.credit || 0)),
        description: l.description || memo,
      })),
      idempotencyKey: (body.idempotency_key as string) || null,
    });
  } catch (e) {
    return acctErr("POSTING_FAILED", e instanceof Error ? e.message : String(e), 422);
  }

  const { data: entry } = await sb
    .from("acct_journal_entries")
    .select("id, entry_no, entry_date, source, reference, memo, total_debit, total_credit, status")
    .eq("id", journalId)
    .maybeSingle();
  return Response.json({ data: entry }, { status: 201 });
}
