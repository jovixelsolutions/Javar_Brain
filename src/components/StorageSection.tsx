import { useCallback, useEffect, useState } from 'react';
import { Download, Pin, PinOff, ArrowUpRight } from 'lucide-react';
import { brainApi, type StorageStats } from '../api/brainApi';
import type { ShortTermEntry } from '../../shared/types';

interface StorageSectionProps {
  userId: string;
  onNotify: (msg: string) => void;
  onRefreshGlobal: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function StorageSection({ userId, onNotify, onRefreshGlobal }: StorageSectionProps) {
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [stmEntries, setStmEntries] = useState<ShortTermEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, stmRes] = await Promise.all([brainApi.getStorage(), brainApi.getStm()]);
      setStorage(sRes.storage);
      setStmEntries(stmRes.entries);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleTogglePin = async (entry: ShortTermEntry) => {
    await brainApi.pinStm(entry.key, !entry.pinned);
    onNotify(entry.pinned ? 'STM entry unpinned.' : 'STM entry pinned (protected from TTL expiry).');
    await loadData();
  };

  const handlePromoteAll = async () => {
    await brainApi.consolidate('manual');
    onNotify('STM promotion & consolidation completed.');
    await loadData();
    onRefreshGlobal();
  };

  const handleExport = async () => {
    const data = await brainApi.exportMemories(userId);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `javar_brain_export_${userId}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`Exported ${data.count} memory records for ${userId}.`);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">RAM / Short-Term Utilization</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {storage ? formatBytes(storage.stm_ram_bytes) : '—'}
          </p>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            {storage?.stm_entries ?? 0} / {storage?.stm_max_entries ?? 2000} slots · {storage?.stm_pinned ?? 0} pinned
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Structured LTM Database</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {storage ? formatBytes(storage.sqlite_db_bytes) : '—'}
          </p>
          <p className="mt-2 text-xs text-slate-500">SQLite WAL + FTS5 + Embeddings</p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Object Media Storage</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {storage ? formatBytes(storage.object_storage_physical_bytes) : '—'}
          </p>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            {storage?.object_storage_files ?? 0} blobs · Saved {storage ? formatBytes(storage.deduplication_saved_bytes) : '0 B'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Disk Capacity & Quarantine</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {storage && storage.free_disk_bytes > 0 ? formatBytes(storage.free_disk_bytes) : 'Local FS'}
          </p>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            Available · {storage?.quarantined_files ?? 0} quarantined
          </p>
        </div>
      </div>

      {/* STM Working Buffer Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">Short-Term Memory (RAM Buffer)</h3>
            <p className="text-xs text-slate-500">
              Low-latency working memory with TTL retention, importance protection, and promotion to LTM
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePromoteAll()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
              Promote Eligible to LTM
            </button>
            <button
              type="button"
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export Backup ({userId})
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading RAM cache entries...</div>
        ) : stmEntries.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">Short-Term Memory buffer is currently empty.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">STM Key & Content Preview</th>
                  <th className="px-4 py-2.5 font-medium">User / Type</th>
                  <th className="px-4 py-2.5 font-medium">Importance / Access</th>
                  <th className="px-4 py-2.5 font-medium">LTM Sync</th>
                  <th className="px-4 py-2.5 text-right font-medium">Protection</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stmEntries.map((e) => (
                  <tr key={e.key} className="hover:bg-slate-50">
                    <td className="px-4 py-3 max-w-md">
                      <div className="font-medium text-slate-900 truncate">{String(e.metadata?.title || e.content)}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400 truncate">{e.key}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      <div className="font-mono">{e.user_id}</div>
                      <div className="text-[11px] text-slate-400">{e.memory_type} · {e.content_type}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700 tabular-nums">
                      {e.importance.toFixed(2)} · {e.access_count} hits
                    </td>
                    <td className="px-4 py-3">
                      <span className={e.promoted_to_ltm ? 'text-emerald-700' : 'text-amber-700'}>
                        {e.promoted_to_ltm ? `Promoted (${e.memory_id})` : 'Transient Working'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(e)}
                        className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium ${
                          e.pinned
                            ? 'border-blue-200 bg-blue-50 text-blue-700'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {e.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                        {e.pinned ? 'Pinned' : 'Pin'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
