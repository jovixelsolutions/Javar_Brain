import type {
  CommandEnvelope,
  CommandResponse,
  MediaAssetRecord,
  MemoryLinkRecord,
  MemoryRecord,
  MemoryVersionRecord,
  RetrievalHit,
  RetrievalQuery,
  ShortTermEntry,
} from '../../shared/types';

export interface AuthUserProfile {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: string;
  created_at?: string;
}

export interface AuthStatusPayload {
  has_account: boolean;
  authenticated: boolean;
  user: AuthUserProfile | null;
}

export interface BrainOverview {
  total_memories: number;
  stm_entries: number;
  stm_hit_rate: number;
  ltm_records: number;
  documents: number;
  images: number;
  videos: number;
  audio_files: number;
  geographical_records: number;
  associations: number;
  entities: number;
  open_conflicts: number;
  active_modules: number;
  gemini_extraction_enabled: boolean;
}

export interface StorageStats {
  stm_ram_bytes: number;
  stm_entries: number;
  stm_max_entries: number;
  stm_pinned: number;
  stm_hit_rate: number;
  sqlite_db_bytes: number;
  object_storage_physical_bytes: number;
  object_storage_logical_bytes: number;
  deduplication_saved_bytes: number;
  object_storage_files: number;
  quarantined_files: number;
  free_disk_bytes: number;
  total_disk_bytes: number;
}

export interface MemoryDetailPayload {
  memory: MemoryRecord;
  media_assets: MediaAssetRecord[];
  versions: MemoryVersionRecord[];
  entities: Array<{ id: string; canonical_name: string; entity_type: string; role: string }>;
  links: Array<MemoryLinkRecord & { source_title?: string; target_title?: string }>;
  conflicts: Array<{
    id: string;
    memory_a_id: string;
    memory_b_id: string;
    subject_key: string;
    reason: string;
    resolution_status: string;
    detected_at: string;
  }>;
}

class BrainApiClient {
  // Session token stays strictly in JS memory (never localStorage or sessionStorage).
  private token: string | null = null;
  private activeUserId = 'USER_001';
  private activeRole: 'admin' | 'module' = 'admin';
  private unauthorizedHandlers = new Set<() => void>();

  public getToken(): string | null {
    return this.token;
  }

  public getActiveUserId(): string {
    return this.activeUserId;
  }

  public getActiveRole(): 'admin' | 'module' {
    return this.activeRole;
  }

  public onUnauthorized(handler: () => void): () => void {
    this.unauthorizedHandlers.add(handler);
    return () => {
      this.unauthorizedHandlers.delete(handler);
    };
  }

  private notifyUnauthorized(): void {
    this.token = null;
    for (const cb of this.unauthorizedHandlers) {
      cb();
    }
  }

  public async getAuthStatus(): Promise<AuthStatusPayload> {
    const headers: Record<string, string> = {};
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch('/api/v1/auth/status', { headers });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to read authentication status.');
    return data as AuthStatusPayload;
  }

  public async signUp(params: {
    email: string;
    display_name: string;
    password: string;
  }): Promise<{ token: string; expires_at: string; user: AuthUserProfile }> {
    const res = await fetch('/api/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.detail || 'Sign up failed.');
    this.token = data.token;
    this.activeUserId = data.user?.user_id || 'USER_001';
    this.activeRole = (data.user?.role as 'admin' | 'module') || 'admin';
    return data;
  }

  public async signIn(params: {
    email: string;
    password: string;
  }): Promise<{ token: string; expires_at: string; user: AuthUserProfile }> {
    const res = await fetch('/api/v1/auth/signin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.detail || 'Sign in failed.');
    this.token = data.token;
    this.activeUserId = data.user?.user_id || 'USER_001';
    this.activeRole = (data.user?.role as 'admin' | 'module') || 'admin';
    return data;
  }

  public async signOut(): Promise<void> {
    const current = this.token;
    this.token = null;
    if (!current) return;
    try {
      await fetch('/api/v1/auth/signout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${current}` },
      });
    } catch {
      // Token cleared in memory regardless of network outcome
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.token) {
      this.notifyUnauthorized();
      throw new Error('Authentication required. Please sign in.');
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    headers.set('X-User-Id', this.activeUserId);
    if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`/api/v1${path}`, { ...init, headers });
    if (res.status === 401) {
      this.notifyUnauthorized();
      throw new Error('Session expired or invalid. Please sign in again.');
    }

    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.detail || `API Error (${res.status})`);
    return data as T;
  }

  public getOverview() {
    return this.request<{ overview: BrainOverview }>('/brain/status');
  }

  public getStorage() {
    return this.request<{ storage: StorageStats }>('/brain/storage');
  }

  public getStm(userId?: string) {
    const qs = userId ? `?user_id=${encodeURIComponent(userId)}` : '';
    return this.request<{ metrics: Record<string, unknown>; entries: ShortTermEntry[] }>(`/brain/stm${qs}`);
  }

  public pinStm(key: string, pinned: boolean) {
    return this.request('/brain/stm/pin', {
      method: 'POST',
      body: JSON.stringify({ key, pinned }),
    });
  }

  public consolidate(triggerType: 'manual' | 'scheduled' | 'event' = 'manual') {
    return this.request<{ summary: Record<string, unknown> }>('/memory/consolidate', {
      method: 'POST',
      body: JSON.stringify({ trigger_type: triggerType }),
    });
  }

  public retrieve(query: RetrievalQuery) {
    return this.request<{
      hits: RetrievalHit[];
      total_candidates: number;
      mode_used: string;
      semantic_available: boolean;
    }>('/memory/retrieve', {
      method: 'POST',
      body: JSON.stringify(query),
    });
  }

  public getMemoryDetail(id: string) {
    return this.request<MemoryDetailPayload>(`/memory/${encodeURIComponent(id)}`);
  }

  public storeText(payload: Record<string, unknown>) {
    return this.request('/memory/store', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public uploadMedia(formData: FormData) {
    return this.request<{
      status: string;
      quarantined?: boolean;
      quarantine_reason?: string;
      memory?: MemoryRecord;
      media_asset?: MediaAssetRecord;
    }>('/media/upload', {
      method: 'POST',
      body: formData,
    });
  }

  public updateMemory(payload: {
    memory_id: string;
    title?: string;
    content?: string;
    tags?: string[];
    categories?: string[];
    change_reason?: string;
  }) {
    return this.request<{ memory: MemoryRecord }>('/memory/update', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  public verifyMemory(memoryId: string, verificationStatus: 'verified' | 'disputed' | 'unverified', confidenceScore = 0.95) {
    return this.request<{ memory: MemoryRecord }>('/memory/verify', {
      method: 'POST',
      body: JSON.stringify({ memory_id: memoryId, verification_status: verificationStatus, confidence_score: confidenceScore }),
    });
  }

  public linkMemories(sourceId: string, targetId: string, relationshipType: string, evidence?: string) {
    return this.request('/memory/link', {
      method: 'POST',
      body: JSON.stringify({ source_memory_id: sourceId, target_memory_id: targetId, relationship_type: relationshipType, evidence }),
    });
  }

  public archiveMemory(memoryId: string, restore = false) {
    return this.request(restore ? '/memory/restore' : '/memory/archive', {
      method: 'POST',
      body: JSON.stringify({ memory_id: memoryId }),
    });
  }

  public deleteMemory(memoryId: string) {
    return this.request<{ deleted: boolean; receiptId: string | null; cleanedLayers: string[] }>(
      `/memory/delete?memory_id=${encodeURIComponent(memoryId)}`,
      { method: 'DELETE' }
    );
  }

  public executeCommand(envelope: CommandEnvelope) {
    return this.request<CommandResponse>('/command', {
      method: 'POST',
      body: JSON.stringify(envelope),
    });
  }

  public exportMemories(userId: string) {
    return this.request<{ exported_at: string; user_id: string; count: number; records: MemoryRecord[] }>('/memory/export', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId }),
    });
  }

  public seedReference(userId = 'USER_001') {
    return this.request<{ created_memories: string[] }>('/brain/seed-reference', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId }),
    });
  }

  public getActivity() {
    return this.request<{
      sensory_queue: Array<Record<string, unknown>>;
      consolidation_runs: Array<Record<string, unknown>>;
      conflicts: Array<Record<string, unknown>>;
      duplicates: Array<Record<string, unknown>>;
    }>('/brain/activity');
  }

  public getLogs() {
    return this.request<{
      api_logs: Array<Record<string, unknown>>;
      audit_logs: Array<Record<string, unknown>>;
      deletion_receipts: Array<Record<string, unknown>>;
    }>('/brain/logs');
  }

  public getUsers() {
    return this.request<{ users: Array<Record<string, unknown>> }>('/users');
  }

  public getKeys() {
    return this.request<{ clients: Array<Record<string, unknown>> }>('/brain/keys');
  }

  public createKey(payload: { name: string; module_type: string; role: string }) {
    return this.request<{ id: string; key_prefix: string; api_key: string; module_type: string; role: string }>('/brain/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public revokeKey(id: string) {
    return this.request(`/brain/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  public mediaUrl(mediaId: string): string {
    return `/api/v1/media/${encodeURIComponent(mediaId)}?raw=1&token=${encodeURIComponent(this.token ?? '')}`;
  }
}

export const brainApi = new BrainApiClient();
