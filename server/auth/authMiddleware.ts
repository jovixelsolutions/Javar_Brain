import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';

export interface AuthContext {
  clientId: string;
  moduleType: string;
  role: 'admin' | 'module' | 'readonly';
  scopes: string[];
  principalUserId: string;
  email?: string;
  displayName?: string;
}

export interface SingleUserProfile {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: string;
  created_at: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export class BrainAuthManager {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  public static hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  public static verifyPassword(password: string, storedHash: string): boolean {
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    const actualBuf = crypto.scryptSync(password, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }

  public hasAccount(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM auth_accounts').get() as { cnt: number };
    return row.cnt > 0;
  }

  public getSingleAccountSummary(): SingleUserProfile | null {
    const row = this.db
      .prepare('SELECT id, user_id, email, display_name, role, created_at FROM auth_accounts LIMIT 1')
      .get() as SingleUserProfile | undefined;
    return row ?? null;
  }

  public signUpSingleUser(params: {
    email: string;
    display_name: string;
    password: string;
  }): { token: string; expires_at: string; user: SingleUserProfile } {
    const email = params.email.trim().toLowerCase();
    const displayName = params.display_name.trim();
    const password = params.password;

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('A valid email address is required.');
    }
    if (!displayName || displayName.length < 2) {
      throw new Error('Display name must be at least 2 characters.');
    }
    if (!password || password.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }

    const accountId = `ACC_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const userId = 'USER_001';
    const now = new Date().toISOString();
    const passwordHash = BrainAuthManager.hashPassword(password);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT COUNT(*) as cnt FROM auth_accounts').get() as { cnt: number };
      if (existing.cnt > 0) {
        throw new Error('ACCOUNT_EXISTS');
      }

      this.db
        .prepare(
          `INSERT INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json, created_at, updated_at)
           VALUES (?, ?, 'admin', 'ORG_JAVAR', 1073741824, 0, 'indefinite', '{}', ?, ?)
           ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, role = 'admin', updated_at = excluded.updated_at`
        )
        .run(userId, displayName, now, now);

      this.db
        .prepare(
          `INSERT INTO auth_accounts (id, singleton_lock, user_id, email, display_name, password_hash, role, created_at, updated_at)
           VALUES (?, 1, ?, ?, ?, ?, 'admin', ?, ?)`
        )
        .run(accountId, userId, email, displayName, passwordHash, now, now);

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback if not in transaction
      }
      if (err instanceof Error && err.message === 'ACCOUNT_EXISTS') {
        throw new Error('Single-user mode: an account is already registered. Please sign in.');
      }
      throw err;
    }

    const session = this.issueSession(accountId, userId, 'admin');
    return {
      ...session,
      user: {
        id: accountId,
        user_id: userId,
        email,
        display_name: displayName,
        role: 'admin',
        created_at: now,
      },
    };
  }

  public signInSingleUser(params: {
    email: string;
    password: string;
  }): { token: string; expires_at: string; user: SingleUserProfile } {
    const email = params.email.trim().toLowerCase();
    const password = params.password;
    if (!email || !password) {
      throw new Error('Email and password are required.');
    }

    const row = this.db
      .prepare('SELECT id, user_id, email, display_name, password_hash, role, created_at FROM auth_accounts WHERE email = ?')
      .get(email) as
      | (SingleUserProfile & { password_hash: string })
      | undefined;

    if (!row || !BrainAuthManager.verifyPassword(password, row.password_hash)) {
      throw new Error('Invalid email or password.');
    }

    const session = this.issueSession(row.id, row.user_id, row.role as 'admin' | 'module');
    return {
      ...session,
      user: {
        id: row.id,
        user_id: row.user_id,
        email: row.email,
        display_name: row.display_name,
        role: row.role,
        created_at: row.created_at,
      },
    };
  }

  private issueSession(accountId: string, userId: string, role: 'admin' | 'module'): {
    token: string;
    expires_at: string;
  } {
    const token = `jvb_usr_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const sessionId = `SES_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();

    this.db
      .prepare(
        `INSERT INTO auth_sessions (id, account_id, user_id, token_hash, role, expires_at, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(sessionId, accountId, userId, tokenHash, role, expiresAt, now);

    return { token, expires_at: expiresAt };
  }

  public signOutToken(rawToken: string): void {
    if (!rawToken) return;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    this.db.prepare('UPDATE auth_sessions SET revoked = 1 WHERE token_hash = ?').run(tokenHash);
  }

  public createApiKey(params: {
    name: string;
    module_type: string;
    role?: 'admin' | 'module' | 'readonly';
    scopes?: string[];
  }): { id: string; key_prefix: string; api_key: string; module_type: string; role: string } {
    const id = `CLI_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const apiKey = `jvb_${crypto.randomBytes(20).toString('hex')}`;
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    const role = params.role ?? 'module';
    const scopes = params.scopes ?? ['read', 'write', 'consolidate'];
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO api_clients (id, name, module_type, key_prefix, key_hash, role, scopes_json, allowed_users_json, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '["*"]', 1, ?)`
      )
      .run(id, params.name, params.module_type, apiKey.slice(0, 12), keyHash, role, JSON.stringify(scopes), now);

    return {
      id,
      key_prefix: apiKey.slice(0, 12),
      api_key: apiKey,
      module_type: params.module_type,
      role,
    };
  }

  public authenticateToken(rawToken: string, requestedUserId?: string): AuthContext | null {
    if (!rawToken) return null;

    if (rawToken.startsWith('jvb_usr_')) {
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const sess = this.db
        .prepare(
          `SELECT s.user_id, s.role, s.expires_at, s.revoked, a.email, a.display_name
           FROM auth_sessions s
           JOIN auth_accounts a ON a.id = s.account_id
           WHERE s.token_hash = ?`
        )
        .get(tokenHash) as
        | { user_id: string; role: string; expires_at: string; revoked: number; email: string; display_name: string }
        | undefined;

      if (!sess || sess.revoked || new Date(sess.expires_at).getTime() < Date.now()) {
        return null;
      }

      return {
        clientId: 'CLI_ADMIN',
        moduleType: 'JAVAR_UI',
        role: sess.role as AuthContext['role'],
        scopes: ['read', 'write', 'consolidate', 'admin'],
        principalUserId: requestedUserId || sess.user_id,
        email: sess.email,
        displayName: sess.display_name,
      };
    }

    const keyHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const row = this.db
      .prepare('SELECT id, module_type, role, scopes_json, active FROM api_clients WHERE key_hash = ?')
      .get(keyHash) as
      | { id: string; module_type: string; role: string; scopes_json: string; active: number }
      | undefined;

    if (!row || !row.active) return null;

    this.db.prepare('UPDATE api_clients SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);

    return {
      clientId: row.id,
      moduleType: row.module_type,
      role: row.role as AuthContext['role'],
      scopes: JSON.parse(row.scopes_json || '["read"]'),
      principalUserId: requestedUserId || 'USER_001',
    };
  }

  public static extractToken(req: Request): string {
    const authHeader = req.headers.authorization;
    const xApiKey = req.headers['x-api-key'];
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    if (typeof xApiKey === 'string') {
      return xApiKey.trim();
    }
    if (queryToken) {
      return queryToken.trim();
    }
    return '';
  }

  public middleware = (req: Request, res: Response, next: NextFunction): void => {
    const token = BrainAuthManager.extractToken(req);
    const requestedUser = typeof req.headers['x-user-id'] === 'string' ? req.headers['x-user-id'].trim() : undefined;
    const ctx = this.authenticateToken(token, requestedUser);

    if (!ctx) {
      res.status(401).json({
        status: 'ERROR',
        message: 'Unauthorized: Sign in or provide a valid API key.',
      });
      return;
    }

    req.auth = ctx;
    next();
  };
}
