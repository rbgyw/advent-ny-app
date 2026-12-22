import { supabase } from "../lib/supabase";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import type { RegistrationDetails } from "../types/registration";
import { withRecoverySession } from '../lib/auth-transport';
import { getAuthEmailError, requireAuthEmail } from '../utils/email-policy';

export class RecoverySessionChangedError extends Error {}
export type RecoveryProof = Readonly<{ userId: string; accessToken: string }>;
const verifiedRecoveryProofs = new WeakSet<RecoveryProof>();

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

  requestPassword(email: string) {
    return supabase.auth.resetPasswordForEmail(requireAuthEmail(email), {
      redirectTo: window.location.origin + '/auth/password/setup',
    });
  },

  async verifyRecovery(tokenHash: string) {
    const result = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
    const { user, session } = result.data;
    let proof: RecoveryProof | undefined;
    if (!result.error && user && session?.access_token && session.user.id === user.id && !getAuthEmailError(user.email)) {
      proof = Object.freeze({ userId: user.id, accessToken: session.access_token });
      verifiedRecoveryProofs.add(proof);
    }
    return { ...result, proof };
  },

  async updateRecoveryPassword(proof: RecoveryProof, password: string, retryAfterUncertain = false) {
    if (!verifiedRecoveryProofs.has(proof)) throw new RecoverySessionChangedError();
    // The verified recovery session must still be the current one. The fetch
    // guard also checks the actual PUT's bearer, closing the check/use gap.
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!session || session.user.id !== proof.userId || session.access_token !== proof.accessToken) {
      throw new RecoverySessionChangedError();
    }
    let samePasswordConfirmed = false;
    const result = await withRecoverySession(proof.accessToken, () => supabase.auth.updateUser({ password }),
      () => { samePasswordConfirmed = true; });
    // The Auth server explicitly compares the submitted candidate against
    // the account's current password before returning 422 same_password.
    // Accept this as confirmation only on an explicit retry after an
    // uncertain save, with the same candidate and still-bound session.
    if (retryAfterUncertain && result.error?.status === 422 &&
        (samePasswordConfirmed || result.error.code === 'same_password')) {
      const { data: { session: current }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !current || current.user.id !== proof.userId || current.access_token !== proof.accessToken ||
          !verifiedRecoveryProofs.has(proof)) {
        throw new RecoverySessionChangedError();
      }
      verifiedRecoveryProofs.delete(proof);
      return { data: { user: current.user }, error: null };
    }
    if (!result.error) verifiedRecoveryProofs.delete(proof);
    return result;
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
