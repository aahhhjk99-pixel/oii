import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { apiFetch } from '../lib/api';
import { getSupabaseClient } from '../lib/supabase';
import type { PublicConfig, UserProfile } from '../types';

interface AuthContextValue {
  config: PublicConfig | null;
  client: SupabaseClient | null;
  session: Session | null;
  profile: UserProfile | null;
  loading: boolean;
  profileError: string | null;
  refreshConfig: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
type SheetsWriteStatus = Pick<PublicConfig, 'sheetsSupabaseWriteEnabled' | 'sheetsAppsScriptWriteEnabled' | 'sheetsWriteEnabled'>;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const refreshProfile = useCallback(async () => {
    const token = session?.access_token;
    if (!token) {
      setProfile(null);
      return null;
    }
    try {
      const result = await apiFetch<{ profile: UserProfile }>('/api/me', token);
      setProfile(result.profile);
      setProfileError(null);
      return result.profile;
    } catch (error) {
      setProfile(null);
      setProfileError(error instanceof Error ? error.message : 'تعذر التحقق من صلاحية الحساب.');
      return null;
    }
  }, [session?.access_token]);

  const refreshConfig = useCallback(async () => {
    const publicConfig = await apiFetch<PublicConfig>('/api/public-config');
    const lockedWriteStatus: SheetsWriteStatus = {
      sheetsSupabaseWriteEnabled: false,
      sheetsAppsScriptWriteEnabled: null,
      sheetsWriteEnabled: false,
    };
    let writeStatus = lockedWriteStatus;
    if (session?.access_token) {
      try {
        writeStatus = await apiFetch<SheetsWriteStatus>('/api/sheets/write-status', session.access_token);
      } catch {
        writeStatus = lockedWriteStatus;
      }
    }
    setConfig({ ...publicConfig, ...writeStatus });
    setClient(getSupabaseClient(publicConfig));
  }, [session?.access_token]);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    void apiFetch<PublicConfig>('/api/public-config')
      .then(async (publicConfig) => {
        if (disposed) return;
        setConfig(publicConfig);
        const supabase = getSupabaseClient(publicConfig);
        setClient(supabase);
        if (!supabase) {
          setLoading(false);
          return;
        }

        const { data } = await supabase.auth.getSession();
        if (!disposed) setSession(data.session);
        const listener = supabase.auth.onAuthStateChange((_event, nextSession) => {
          if (disposed) return;
          setSession(nextSession);
          if (!nextSession) {
            setProfile(null);
            setProfileError(null);
          }
        });
        unsubscribe = () => listener.data.subscription.unsubscribe();
      })
      .catch(() => {
        if (!disposed) setProfileError('تعذر تحميل إعدادات الدخول من الخادم.');
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!session?.access_token) {
      setProfile(null);
      setConfig((current) => current ? {
        ...current,
        sheetsSupabaseWriteEnabled: false,
        sheetsAppsScriptWriteEnabled: null,
        sheetsWriteEnabled: false,
      } : current);
      return;
    }
    void refreshProfile();
  }, [session?.access_token, refreshProfile]);

  useEffect(() => {
    if (!session?.access_token) return;
    void refreshConfig();
  }, [session?.access_token, refreshConfig]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!client) throw new Error('خدمة الدخول غير مهيأة بعد.');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw new Error('البريد أو كلمة المرور غير صحيحة، أو الحساب غير مفعل.');
    // New-device alert (best effort; never blocks login).
    if (data.session?.access_token) {
      void apiFetch('/api/auth/login-alert', data.session.access_token, { method: 'POST', body: '{}' }).catch(() => undefined);
    }
  }, [client]);

  const signOut = useCallback(async () => {
    await client?.auth.signOut();
    setSession(null);
    setProfile(null);
  }, [client]);

  const value = useMemo<AuthContextValue>(() => ({
    config, client, session, profile, loading, profileError, refreshConfig, refreshProfile, signIn, signOut,
  }), [config, client, session, profile, loading, profileError, refreshConfig, refreshProfile, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth يجب أن يستخدم داخل AuthProvider');
  return value;
}
