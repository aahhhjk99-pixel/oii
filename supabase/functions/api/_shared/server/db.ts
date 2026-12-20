import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from './config.ts';

let adminClient: SupabaseClient | null = null;
let authClient: SupabaseClient | null = null;

export class ServiceConfigurationError extends Error {
  constructor() {
    super('خدمة قاعدة التشغيل غير مهيأة على الخادم.');
    this.name = 'ServiceConfigurationError';
  }
}

export function getAdminClient(): SupabaseClient {
  if (!SUPABASE_SERVICE_ROLE_KEY) throw new ServiceConfigurationError();
  if (!adminClient) {
    adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { headers: { 'X-Client-Info': 'nawras-operations-server' } },
    });
  }
  return adminClient;
}

export function getAuthClient(): SupabaseClient {
  if (!SUPABASE_PUBLISHABLE_KEY) throw new ServiceConfigurationError();
  if (!authClient) {
    authClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
  }
  return authClient;
}

/**
 * Client that calls PostgREST with the signed-in user's token. RLS on app_users allows
 * each account to read only its own profile row (see the self-profile select policy).
 */
export function getUserSessionClient(accessToken: string): SupabaseClient {
  if (!SUPABASE_PUBLISHABLE_KEY) throw new ServiceConfigurationError();
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}`, 'X-Client-Info': 'nawras-operations-server' } },
  });
}
