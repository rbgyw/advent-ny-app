import { supabase } from "../lib/supabase";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import type { RegistrationDetails } from "../types/registration";
import { requireAuthEmail } from '../utils/email-policy';

export const authService = {
  async waitForInitialization() {
    await supabase.auth.initialize();
  },

  async getCurrentUser() {
    return supabase.auth.getUser();
  },

  async register(email: string, details?: RegistrationDetails) {
    return supabase.auth.signInWithOtp({
      email: requireAuthEmail(email),
      options: {
        shouldCreateUser: true,
        ...(details ? { data: {
          full_name: details.fullName,
          workplace: details.workplace,
          personal_data_consent: details.consent,
          personal_data_consent_at: details.consent ? new Date().toISOString() : null,
        } } : {}),
      },
    });
  },

  async login(email: string) {
    return supabase.auth.signInWithOtp({
      email: requireAuthEmail(email), options: { shouldCreateUser: false },
    });
  },

  async loginWithPassword(email: string, password: string) {
    return supabase.auth.signInWithPassword({ email: requireAuthEmail(email), password });
  },

  async logout() {
    return supabase.auth.signOut();
  },

  async verifyEmailCode(email: string, token: string) {
    return supabase.auth.verifyOtp({
      email: requireAuthEmail(email), token, type: 'email',
    });
  },

  async resendEmailCode(email: string) {
    return this.login(email);
  },

  onAuthStateChange(
    callback: (event: AuthChangeEvent, session: Session | null) => void,
  ) {
    return supabase.auth.onAuthStateChange(callback);
  },
};
