import { Injectable, inject } from '@angular/core';
import { Config } from '@/services/config';
import { PortalAuthService } from '@/services/portal-auth.service';

export class PortalApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

/**
 * Calls to the PATIENT door of the API (/portal/…).
 *
 * Uses `fetch` on purpose, not Angular's HttpClient: the application's HTTP
 * interceptors belong to the staff sign-in (they attach the staff token and
 * send the browser to the staff login on a 401). Patient calls must never go
 * through them.
 */
@Injectable({ providedIn: 'root' })
export class PortalApiService {
    private auth = inject(PortalAuthService);

    get<T = any>(path: string): Promise<T> { return this.send<T>('GET', path); }
    post<T = any>(path: string, body: object): Promise<T> { return this.send<T>('POST', path, body); }

    private async send<T>(method: string, path: string, body?: object): Promise<T> {
        const token = this.auth.token;
        if (!token) throw new PortalApiError(401, 'Please sign in again.');
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (body) headers['Content-Type'] = 'application/json';
        const res = await fetch(`${Config.getBaseUrl()}/portal/${path}`, {
            method, mode: 'cors',
            headers,
            body: body ? JSON.stringify(body) : undefined
        });
        const text = await res.text();
        let parsed: any = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        if (res.status === 401) { this.auth.signOut(); throw new PortalApiError(401, 'Please sign in again.'); }
        if (!res.ok) throw new PortalApiError(res.status, parsed?.message || 'Something went wrong. Please try again.');
        return parsed as T;
    }
}
