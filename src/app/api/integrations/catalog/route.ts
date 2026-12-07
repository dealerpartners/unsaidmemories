import { NextResponse } from "next/server";
import { loadProviders } from "@/lib/integrations/library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/integrations/catalog
 *
 * The integrations provider library, read from the repo
 * (`src/lib/integrations/providers/`, 1,846 JSONs installed from
 * Unleashe 2026-12-06). Returns every provider: code, name, category,
 * docs/api URLs, and the connect config in `notes.connect` where one
 * exists. A provider is connectable when a connect config exists.
 * No database read — the JSON files are the source of truth.
 */
export async function GET() {
  try {
    const providers = loadProviders();
    return NextResponse.json({ providers, count: providers.length });
  } catch (e) {
    return NextResponse.json(
      { error: { code: "CATALOG_READ_FAILED", message: e instanceof Error ? e.message : String(e) } },
      { status: 500 },
    );
  }
}
