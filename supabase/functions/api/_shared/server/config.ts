/**
 * Values loaded at runtime (e.g. from Supabase secrets) take precedence over process env.
 * The Supabase Edge Function fills this before importing the application.
 */
// Filled before the app modules load (see supabase/functions/api/index.ts). A global is used so
// bundlers that snapshot ES module exports still share the same object.
const runtimeEnvStore = ((globalThis as Record<string, unknown>).__NAWRAS_RUNTIME_ENV ||= {}) as Record<string, string>;
export const RUNTIME_ENV: Record<string, string> = runtimeEnvStore;
export const envValue = (name: string): string | undefined => {
  if (RUNTIME_ENV[name] !== undefined) return RUNTIME_ENV[name];
  try { return typeof process !== 'undefined' && process.env ? process.env[name] : undefined; } catch { return undefined; }
};

export const SUPABASE_URL = envValue('SUPABASE_URL') || 'https://oqveornzaibizvsxhkqb.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = envValue('SUPABASE_PUBLISHABLE_KEY') || 'sb_publishable_UCf_KMT2oqO2_dqAwZKPPw_qXUCSsY2';
export const SUPABASE_SERVICE_ROLE_KEY = envValue('SUPABASE_SERVICE_ROLE_KEY') || '';
export const NAWRAS_BOOTSTRAP_TOKEN = envValue('NAWRAS_BOOTSTRAP_TOKEN') || '';
export const GOOGLE_SHEETS_ID = '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ';
// Public Web App URL; an environment-specific URL may override this default.
export const GOOGLE_APPS_SCRIPT_URL = envValue('GOOGLE_APPS_SCRIPT_URL')?.trim()
  || 'https://script.google.com/macros/s/AKfycbxlo9ey2sTp7U-MgjnRbXsKCtqOd10dA4LQ73mBCDlcP8VHm5rQajrfk6I9zwn8RIyZqQ/exec';
export const GOOGLE_SHEETS_BRIDGE_HMAC_SECRET = envValue('GOOGLE_SHEETS_BRIDGE_HMAC_SECRET')?.trim() || '';

function validAppsScriptUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && url.hostname === 'script.google.com'
      && /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname)
      && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const validHexBridgeSecret = /^[a-fA-F0-9]{64,}$/.test(GOOGLE_SHEETS_BRIDGE_HMAC_SECRET)
  && new Set(GOOGLE_SHEETS_BRIDGE_HMAC_SECRET.toLowerCase()).size >= 12;
const validTextBridgeSecret = /^[\x21-\x7E]{64,}$/.test(GOOGLE_SHEETS_BRIDGE_HMAC_SECRET)
  && new Set(GOOGLE_SHEETS_BRIDGE_HMAC_SECRET).size >= 20
  && [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(GOOGLE_SHEETS_BRIDGE_HMAC_SECRET)).length >= 3;
const validBridgeSecret = validHexBridgeSecret || validTextBridgeSecret;

export const appConfiguration = {
  supabaseUrl: SUPABASE_URL,
  publishableKey: SUPABASE_PUBLISHABLE_KEY,
  supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && SUPABASE_SERVICE_ROLE_KEY),
  bootstrapConfigured: Boolean(SUPABASE_SERVICE_ROLE_KEY && NAWRAS_BOOTSTRAP_TOKEN),
  sheetsReadConfigured: validAppsScriptUrl(GOOGLE_APPS_SCRIPT_URL) && validBridgeSecret,
  appMode: 'preview' as const,
};
