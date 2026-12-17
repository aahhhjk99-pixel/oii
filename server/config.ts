export const SUPABASE_URL = process.env.SUPABASE_URL || 'https://oqveornzaibizvsxhkqb.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_UCf_KMT2oqO2_dqAwZKPPw_qXUCSsY2';
export const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const NAWRAS_BOOTSTRAP_TOKEN = process.env.NAWRAS_BOOTSTRAP_TOKEN || '';
export const GOOGLE_SHEETS_ID = '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ';
// Public Web App URL; an environment-specific URL may override this default.
export const GOOGLE_APPS_SCRIPT_URL = process.env.GOOGLE_APPS_SCRIPT_URL?.trim()
  || 'https://script.google.com/macros/s/AKfycbxlo9ey2sTp7U-MgjnRbXsKCtqOd10dA4LQ73mBCDlcP8VHm5rQajrfk6I9zwn8RIyZqQ/exec';
export const GOOGLE_SHEETS_BRIDGE_HMAC_SECRET = process.env.GOOGLE_SHEETS_BRIDGE_HMAC_SECRET?.trim() || '';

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
