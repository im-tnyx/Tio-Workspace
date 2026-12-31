import { validNewPassword } from '../../../shared/utils/passwordPolicy.ts';

export type AuthPurpose = 'signup' | 'recovery';
export interface DevelopmentAuthTransport {
  edge(path: string, body: Record<string, string>): Promise<Record<string, unknown>>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}

// No tokens, passwords or grants are returned to presentation components.
// This controller never grants access to Home or local workout storage.
export class DevelopmentAuth {
  private grant: { id: string; email: string; purpose: AuthPurpose } | null = null;
  private generation = 0;
  private transport: DevelopmentAuthTransport;
  constructor(transport: DevelopmentAuthTransport) { this.transport = transport; }
  clear() { this.generation++; this.grant = null; }
  private synthetic(email: string) {
    if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@example\.invalid$/.test(email)) {
      this.clear();
      throw new Error('synthetic_identity_required');
    }
  }
  async request(email: string, purpose: AuthPurpose) {
    this.synthetic(email);
    this.clear();
    await this.transport.edge(`/${purpose}/request`, { email });
  }
  async verify(email: string, code: string, purpose: AuthPurpose) {
    this.synthetic(email);
    this.grant = null;
    const generation = ++this.generation;
    const result = await this.transport.edge(`/${purpose}/verify`, { email, code });
    if (generation !== this.generation || typeof result.grantId !== 'string' || !result.grantId) {
      throw new Error('request_rejected');
    }
    this.grant = { id: result.grantId, email, purpose };
  }
  async complete(email: string, password: string, purpose: AuthPurpose) {
    this.synthetic(email);
    const grant = this.grant;
    if (!grant || grant.email !== email || grant.purpose !== purpose) {
      this.clear();
      throw new Error('request_rejected');
    }
    // Recoverable local errors neither dispatch nor discard a valid grant.
    // Server expiry remains authoritative; this does not renew the grant.
    if (!validNewPassword(password)) throw new Error('invalid_new_password');
    this.clear(); // Never automatically replay an uncertain enrollment/reset.
    const result = await this.transport.edge(`/${purpose}/${purpose === 'signup' ? 'enroll' : 'reset'}`,
      { email, password, grantId: grant.id });
    if (result.completed !== true) throw new Error('request_rejected');
    if (purpose === 'recovery') await this.transport.signOut();
  }
  async signIn(email: string, password: string) {
    this.synthetic(email);
    this.clear();
    await this.transport.signIn(email, password);
  }
  async signOut() { this.clear(); await this.transport.signOut(); }
}
