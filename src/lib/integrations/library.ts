import fs from 'fs';
import path from 'path';

/**
 * The integrations library, read from the repo — not the database.
 *
 * Installed from Unleashe 2026-12-06: the provider catalog (1,846 rows)
 * exported from Unleashe's `integration_providers` table into JSON files
 * in `src/lib/integrations/providers/`, kept in git. The JSON files are
 * the source of truth for the library; the database table remains as the
 * FK parent for tenant connection state where it exists, but no library
 * read goes through it.
 *
 * Named `library.ts` (not `providers.ts`) because this repo already has
 * `src/lib/integrations/providers.ts` — the social provider registry
 * (Postiz pattern) for X/Facebook/Instagram/etc. That file is untouched.
 *
 * Server-only: this reads from disk. Do not import it from client
 * components; the catalog API is the client-facing surface.
 */

export interface ProviderRow {
  code: string;
  name: string;
  category: string;
  docs_url: string | null;
  api_base_url: string | null;
  is_enabled: boolean;
  notes: Record<string, unknown>;
}

const PROVIDERS_DIR = path.join(process.cwd(), 'src', 'lib', 'integrations', 'providers');

let cache: ProviderRow[] | null = null;

/** All library rows, ordered by name then code. */
export function loadProviders(): ProviderRow[] {
  if (cache) return cache;
  if (!fs.existsSync(PROVIDERS_DIR)) {
    throw new Error(`Integration providers directory missing: ${PROVIDERS_DIR}`);
  }
  const rows: ProviderRow[] = [];
  for (const file of fs.readdirSync(PROVIDERS_DIR)) {
    if (!file.endsWith('.json') || file.startsWith('_')) continue;
    const data = JSON.parse(fs.readFileSync(path.join(PROVIDERS_DIR, file), 'utf8')) as ProviderRow;
    rows.push(data);
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
  cache = rows;
  return rows;
}

/** One provider by code, or null. */
export function getProviderRow(code: string): ProviderRow | null {
  return loadProviders().find((p) => p.code === code) ?? null;
}
