import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { brainApi, type AuthUserProfile } from '../api/brainApi';

interface SecurityUsersSectionProps {
  currentUser: AuthUserProfile;
  onNotify: (msg: string) => void;
}

export function SecurityUsersSection({ currentUser, onNotify }: SecurityUsersSectionProps) {
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [clients, setClients] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [receipts, setReceipts] = useState<Array<Record<string, unknown>>>([]);

  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyModule, setNewKeyModule] = useState('JAVAR_THINKING_ENGINE');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const loadSecurityData = useCallback(async () => {
    const [uRes, kRes, lRes] = await Promise.all([brainApi.getUsers(), brainApi.getKeys(), brainApi.getLogs()]);
    setUsers(uRes.users);
    setClients(kRes.clients);
    setAuditLogs(lRes.audit_logs);
    setReceipts(lRes.deletion_receipts);
  }, []);

  useEffect(() => {
    void loadSecurityData();
  }, [loadSecurityData]);

  const handleCreateKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    const created = await brainApi.createKey({
      name: newKeyName.trim(),
      module_type: newKeyModule,
      role: 'module',
    });
    setRevealedKey(created.api_key);
    setNewKeyName('');
    onNotify('API key provisioned. Copy it now—it will not be shown again.');
    await loadSecurityData();
  };

  const handleRevokeKey = async (id: string) => {
    await brainApi.revokeKey(id);
    onNotify('API key revoked.');
    await loadSecurityData();
  };

  const ownerSpace = users.find((u) => String(u.id) === currentUser.user_id);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 lg:col-span-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">Single-User Account & Memory Space</h3>
              <p className="text-xs text-slate-500">
                Database singleton lock enforces a single authenticated owner account with scrypt password hashing
              </p>
            </div>
            <ShieldCheck className="h-5 w-5 text-blue-600 shrink-0" />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-slate-100 pt-4 text-xs">
            <div>
              <div className="text-slate-500">Owner Name</div>
              <div className="mt-0.5 font-medium text-slate-900">{currentUser.display_name}</div>
            </div>
            <div>
              <div className="text-slate-500">Email Address</div>
              <div className="mt-0.5 font-mono text-slate-900">{currentUser.email}</div>
            </div>
            <div>
              <div className="text-slate-500">Memory Space ID</div>
              <div className="mt-0.5 font-mono text-slate-900">{currentUser.user_id}</div>
            </div>
            <div>
              <div className="text-slate-500">Stored Records</div>
              <div className="mt-0.5 font-mono tabular-nums text-slate-900">
                {Number(ownerSpace?.memory_count ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Role & Retention</div>
              <div className="mt-0.5 text-slate-900">
                {currentUser.role} · {String(ownerSpace?.retention_policy ?? 'indefinite')}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Backend Compliance</div>
              <div className="mt-0.5 text-slate-900">Python FastAPI + PostgreSQL (pgvector)</div>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 lg:col-span-5">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">External Module API Keys</h3>
            <p className="text-xs text-slate-500">Keys are stored as SHA-256 digests and scoped by module type</p>
          </div>

          {revealedKey && (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs space-y-1.5">
              <div className="font-semibold text-emerald-900">New API Key Provisioned (copy once):</div>
              <div className="flex items-center justify-between gap-2 font-mono text-emerald-800 break-all">
                <span>{revealedKey}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(revealedKey);
                    onNotify('API key copied to clipboard.');
                  }}
                  className="shrink-0 rounded border border-emerald-300 bg-white p-1 text-emerald-800 hover:bg-emerald-100"
                  aria-label="Copy key"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <form onSubmit={handleCreateKey} className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Client Name (e.g. Thinking Node B)"
                className="flex-1 rounded border border-slate-200 px-2.5 py-1.5 text-xs"
              />
              <select
                value={newKeyModule}
                onChange={(e) => setNewKeyModule(e.target.value)}
                className="rounded border border-slate-200 bg-white px-2 py-1.5 text-xs"
              >
                <option value="JAVAR_THINKING_ENGINE">Thinking Engine</option>
                <option value="JAVAR_VOICE_ENGINE">Voice Engine</option>
                <option value="JAVAR_CHARACTER_ENGINE">Character Engine</option>
                <option value="EXTERNAL_APP">External App</option>
              </select>
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Provision API Key
            </button>
          </form>

          <div className="divide-y divide-slate-100 text-xs">
            {clients.map((c) => (
              <div key={String(c.id)} className="flex items-center justify-between py-2">
                <div>
                  <div className="font-medium text-slate-900">{String(c.name)}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {String(c.key_prefix)}... · {String(c.role)}
                  </div>
                </div>
                {c.active ? (
                  <button
                    type="button"
                    onClick={() => void handleRevokeKey(String(c.id))}
                    className="rounded border border-red-200 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                  >
                    Revoke
                  </button>
                ) : (
                  <span className="font-mono text-[11px] text-slate-400">Revoked</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h4 className="font-display text-sm font-semibold text-slate-900">
              Verifiable Deletion Receipts ({receipts.length})
            </h4>
          </div>
          {receipts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No deletion receipts issued yet.</div>
          ) : (
            <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto text-xs">
              {receipts.map((r) => (
                <div key={String(r.id)} className="px-4 py-2.5">
                  <div className="flex items-center justify-between font-mono text-slate-900">
                    <span>{String(r.id)} · {String(r.target_id)}</span>
                    <span className="text-slate-400">{new Date(String(r.verified_at)).toLocaleTimeString()}</span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    Cleaned: {String(r.cleaned_layers_json)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h4 className="font-display text-sm font-semibold text-slate-900">Security Audit Trail</h4>
          </div>
          <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto text-xs">
            {auditLogs.map((a) => (
              <div key={String(a.id)} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <span className="font-mono font-medium text-slate-900">{String(a.action)}</span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="font-mono text-slate-600">{String(a.target_id)}</span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="text-slate-500">{String(a.actor_id)}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                  {new Date(String(a.created_at)).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
