import type { CommandEnvelope, CommandResponse, RetrievalQuery } from '../shared/types.ts';

export class JavarBrainClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly sourceModule: string;

  constructor(options: { baseUrl: string; apiKey: string; sourceModule: string }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.sourceModule = options.sourceModule;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${this.baseUrl}/api/v1${path}`, { ...init, headers });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message || `Brain API error (${res.status})`);
    }
    return data as T;
  }

  public executeCommand<T = unknown>(envelope: Omit<CommandEnvelope, 'source'>): Promise<CommandResponse<T>> {
    return this.request<CommandResponse<T>>('/command', {
      method: 'POST',
      body: JSON.stringify({
        ...envelope,
        source: this.sourceModule,
        timestamp: envelope.timestamp ?? new Date().toISOString(),
      }),
    });
  }

  public storeMemory(params: {
    user_id: string;
    title?: string;
    content: string;
    memory_type?: string;
    categories?: string[];
    tags?: string[];
    access_level?: 'private' | 'shared' | 'organization' | 'public' | 'system';
  }) {
    return this.request('/memory/store', {
      method: 'POST',
      body: JSON.stringify({ ...params, source: this.sourceModule }),
    });
  }

  public retrieve(query: RetrievalQuery) {
    return this.request('/memory/retrieve', {
      method: 'POST',
      body: JSON.stringify(query),
    });
  }

  public consolidate() {
    return this.request('/memory/consolidate', {
      method: 'POST',
      body: JSON.stringify({ trigger_type: 'manual' }),
    });
  }
}
