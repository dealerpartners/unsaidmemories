import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, accountByCode,
} from "@/lib/accountingServer";

/**
 * GET /api/accounting/chart-of-accounts — Chart of Accounts (Frappe DocType).
 * Query: ?type=asset|liability|equity|revenue|expense, ?q= (code/name search),
 * ?posting_only=true (only accounts that accept postings).
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const type = searchParams.get("type");
  const q = searchParams.get("q")?.trim();
  const postingOnly = searchParams.get("posting_only") === "true";

  let query = sb
    .from("acct_chart_of_accounts")
    .select("id, code, name, account_type, normal_balance, subtype, description, is_control_account, is_reconcilable, is_posting_allowed, is_system, is_active, parent_account_id, created_at")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("code", { ascending: true });
  if (type) query = query.eq("account_type", type);
  if (postingOnly) query = query.eq("is_posting_allowed", true);
  if (q) query = query.or(`code.ilike.%${q}%,name.ilike.%${q}%`);

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];
  return Response.json({
    data: rows,
    meta: {
      total: rows.length,
      by_type: ["asset", "liability", "equity", "revenue", "expense"].map((t) => ({
        type: t,
        count: rows.filter((r) => r.account_type === t).length,
      })),
    },
  });
}

/**
 * POST /api/accounting/chart-of-accounts — create a GL account.
 * Body: { code, name, account_type, subtype?, description?, parent_account_id? }
 * normal_balance follows the account type (asset/expense debit, rest credit).
 */
export async function POST(req: NextRequest) {
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const code = String(body.code || "").trim();
  const name = String(body.name || "").trim();
  const accountType = String(body.account_type || "").trim();
  if (!code) return acctErr("VALIDATION", "code is required", 400);
  if (!name) return acctErr("VALIDATION", "name is required", 400);
  if (!["asset", "liability", "equity", "revenue", "expense"].includes(accountType)) {
    return acctErr("VALIDATION", "account_type must be asset, liability, equity, revenue, or expense", 400);
  }

  const sb = supabaseAdmin();
  const existing = await accountByCode(sb, code);
  if (existing) return acctErr("VALIDATION", `Account ${code} already exists (${existing.name})`, 409);

  // A fresh tenant has no entity yet; reuse the tenant's first entity.
  const { data: entity } = await sb
    .from("acct_entities")
    .select("id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!entity) return acctErr("NO_ENTITY", "No accounting entity exists for this tenant — seed the books first", 422);

  const { data, error } = await sb
    .from("acct_chart_of_accounts")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      entity_id: (entity as { id: string }).id,
      parent_account_id: (body.parent_account_id as string) || null,
      code,
      name,
      account_type: accountType,
      normal_balance: accountType === "asset" || accountType === "expense" ? "debit" : "credit",
      subtype: (body.subtype as string) || null,
      description: (body.description as string) || null,
      currency: "USD",
      is_posting_allowed: true,
      is_active: true,
      metadata: {},
    })
    .select("id, code, name, account_type, normal_balance, subtype, is_active")
    .single();
  if (error) return acctErr("INTERNAL", error.message, 500);
  return Response.json({ data }, { status: 201 });
}
