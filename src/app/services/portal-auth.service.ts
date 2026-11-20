import { Injectable } from '@angular/core';
import { PORTAL_CONFIG } from '@/services/portal-config';

export type PortalSignIn =
    | { kind: 'ok' }
    | { kind: 'new-password'; session: string; email: string }
    | { kind: 'error'; message: string };

const TOKEN_KEY = 'portalIdToken';
const EXPIRY_KEY = 'portalTokenExpiresAt';

/**
 * Sign-in for PATIENTS (the patient user pool). Completely separate from the
 * staff sign-in: different pool, different storage keys, and the token is only
 * ever sent to /portal/… routes.
 *
 * The ID token is kept in sessionStorage: it disappears when the tab closes,
 * and it lasts one hour.
 */
@Injectable({ providedIn: 'root' })
export class PortalAuthService {
    private readonly endpoint = `https://cognito-idp.${PORTAL_CONFIG.region}.amazonaws.com/`;

    /** The current ID token, or null when signed out or expired. */
    get token(): string | null {
        const t = sessionStorage.getItem(TOKEN_KEY);
        const exp = Number(sessionStorage.getItem(EXPIRY_KEY) || 0);
        if (!t || Date.now() >= exp) { this.signOut(); return null; }
        return t;
    }

    async signIn(email: string, password: string): Promise<PortalSignIn> {
        try {
            const r = await this.call('InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: PORTAL_CONFIG.clientId, AuthParameters: { USERNAME: email.trim().toLowerCase(), PASSWORD: password } });
            return this.finish(r, email);
        } catch (e: any) { return { kind: 'error', message: this.friendly(e) }; }
    }

    /** First sign-in with the temporary password from the invitation e-mail: the patient chooses their own. */
    async setNewPassword(email: string, session: string, newPassword: string): Promise<PortalSignIn> {
        try {
            const r = await this.call('RespondToAuthChallenge', {
                ChallengeName: 'NEW_PASSWORD_REQUIRED', ClientId: PORTAL_CONFIG.clientId, Session: session,
                ChallengeResponses: { USERNAME: email.trim().toLowerCase(), NEW_PASSWORD: newPassword }
            });
            return this.finish(r, email);
        } catch (e: any) { return { kind: 'error', message: this.friendly(e) }; }
    }

    /** Step 1 of "I forgot my password": Cognito e-mails a code. Always answers the same, whether the address exists or not. */
    async forgotPassword(email: string): Promise<void> {
        try { await this.call('ForgotPassword', { ClientId: PORTAL_CONFIG.clientId, Username: email.trim().toLowerCase() }); } catch { /* never reveal whether the address exists */ }
    }

    /** Step 2: the code from the e-mail plus the new password. */
    async confirmForgotPassword(email: string, code: string, newPassword: string): Promise<string | null> {
        try {
            await this.call('ConfirmForgotPassword', { ClientId: PORTAL_CONFIG.clientId, Username: email.trim().toLowerCase(), ConfirmationCode: code.trim(), Password: newPassword });
            return null;
        } catch (e: any) { return this.friendly(e); }
    }

    signOut(): void {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(EXPIRY_KEY);
    }

    private finish(r: any, email: string): PortalSignIn {
        if (r?.ChallengeName === 'NEW_PASSWORD_REQUIRED') return { kind: 'new-password', session: r.Session, email };
        if (r?.ChallengeName) return { kind: 'error', message: 'This account needs a sign-in step the portal does not support yet. Please contact the hospital.' };
        const a = r?.AuthenticationResult;
        if (!a?.IdToken) return { kind: 'error', message: 'Sign-in failed. Please try again.' };
        sessionStorage.setItem(TOKEN_KEY, a.IdToken);
        sessionStorage.setItem(EXPIRY_KEY, String(Date.now() + (Number(a.ExpiresIn) || 3600) * 1000 - 30000));
        return { kind: 'ok' };
    }

    private async call(action: string, body: object): Promise<any> {
        const res = await fetch(this.endpoint, {
            method: 'POST', mode: 'cors',
            headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + action },
            body: JSON.stringify(body)
        });
        const text = await res.text();
        let parsed: any = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        if (!res.ok) { const err: any = new Error(parsed?.message || 'error'); err.code = String(parsed?.__type || '').split('#').pop(); throw err; }
        return parsed || {};
    }

    /** Never show raw AWS error names; never say whether an e-mail address exists. */
    private friendly(e: any): string {
        switch (e?.code) {
            case 'NotAuthorizedException':
            case 'UserNotFoundException': return 'The e-mail address or the password is not correct.';
            case 'InvalidPasswordException': return 'The new password is too weak. Use at least 12 characters with upper and lower case letters, a digit and a symbol.';
            case 'CodeMismatchException':
            case 'ExpiredCodeException': return 'The code is not correct or has expired. Ask for a new one.';
            case 'TooManyRequestsException':
            case 'LimitExceededException':
            case 'TooManyFailedAttemptsException': return 'Too many attempts. Please wait a few minutes and try again.';
            default: return 'Something went wrong. Please try again.';
        }
    }
}
