export const SUPABASE_URL = process.env.SUPABASE_URL || 'https://oqveornzaibizvsxhkqb.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_UCf_KMT2oqO2_dqAwZKPPw_qXUCSsY2';
export const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const NAWRAS_BOOTSTRAP_TOKEN = process.env.NAWRAS_BOOTSTRAP_TOKEN || '';
export const GOOGLE_SHEETS_ID = '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ';

export const appConfiguration = {
  supabaseUrl: SUPABASE_URL,
  publishableKey: SUPABASE_PUBLISHABLE_KEY,
  supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && SUPABASE_SERVICE_ROLE_KEY),
  bootstrapConfigured: Boolean(SUPABASE_SERVICE_ROLE_KEY && NAWRAS_BOOTSTRAP_TOKEN),
  sheetsReadConfigured: false,
  sheetsWriteEnabled: false as const,
  appMode: 'preview' as const,
};
