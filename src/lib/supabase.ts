import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PublicConfig } from '../types';

let client: SupabaseClient | null = null;
let clientKey = '';

export function getSupabaseClient(config: PublicConfig): SupabaseClient | null {
  if (!config.supabaseUrl || !config.publishableKey) return null;
  if (client && clientKey === config.publishableKey) return client;

  clientKey = config.publishableKey;
  client = createClient(config.supabaseUrl, config.publishableKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
    },
  });
  return client;
}
