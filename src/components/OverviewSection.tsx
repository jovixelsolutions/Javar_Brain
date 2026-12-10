import type { BrainOverview } from '../api/brainApi';

interface LiveEventItem {
  type: string;
  timestamp: string;
  source?: string;
  payload: Record<string, unknown>;
}

interface OverviewSectionProps {
  overview: BrainOverview | null;
  loading: boolean;
  wsConnected: boolean;
  events: LiveEventItem[];
  onSeedReference: () => void;
  seeding: boolean;
  onOpenIngest: () => void;
  onNavigate: (tab: 'explorer' | 'storage' | 'learning' | 'api' | 'security') => void;
}

export function OverviewSection({
  overview,
  loading,
  wsConnected,
  events,
  onSeedReference,
  seeding,
  onOpenIngest,
  onNavigate,
}: OverviewSectionProps) {
  if (loading && !overview) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-lg border border-slate-200 bg-white p-5" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white" />
      </div>
    );
  }

  const isEmpty = overview && overview.total_memories === 0 && overview.stm_entries === 0;

  return (
    <div className="space-y-8">
      {isEmpty && (
        <div className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold text-slate-900">Memory Store Is Empty</h2>
            <p className="max-w-2xl text-sm text-slate-600">
              Ingest text, episodic events, procedures, or multimodal files directly, or load the reference dataset (Horizon Academy documents, SVG illustration, GeoJSON coordinates, and conflicting claims) to inspect retrieval and association graphs.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={onSeedReference}
              disabled={seeding}
              className="rounded-md border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap disabled:opacity-50"
            >
              {seeding ? 'Loading Dataset...' : 'Load Reference Dataset'}
            </button>
            <button
              type="button"
              onClick={onOpenIngest}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
            >
              Ingest First Memory
            </button>
          </div>
        </div>
      )}

      {/* Primary KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Total Stored Memories</p>
          <p className="mt-2 font-mono text-3xl font-semibold text-slate-900 tabular-nums">
            {overview?.total_memories ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            LTM Permanent <span aria-hidden="true">·</span> {overview?.open_conflicts ?? 0} Open Conflicts
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Short-Term Memory (RAM)</p>
          <p className="mt-2 font-mono text-3xl font-semibold text-slate-900 tabular-nums">
            {overview?.stm_entries ?? 0}
          </p>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            Hit Rate {Math.round((overview?.stm_hit_rate ?? 0) * 100)}% <span aria-hidden="true">·</span> Active Buffer
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Associative Graph</p>
          <p className="mt-2 font-mono text-3xl font-semibold text-slate-900 tabular-nums">
            {overview?.associations ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Typed Links <span aria-hidden="true">·</span> {overview?.entities ?? 0} Canonical Entities
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">External Modules & Extraction</p>
          <p className="mt-2 font-mono text-3xl font-semibold text-slate-900 tabular-nums">
            {overview?.active_modules ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {overview?.gemini_extraction_enabled ? 'Gemini Extraction Active' : 'Structural Extraction Only'}
          </p>
        </div>
      </div>

      {/* Multimodal Inventory + Real-Time Event Feed */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <h3 className="font-display text-sm font-semibold text-slate-900">Multimodal Distribution</h3>
            <button
              type="button"
              onClick={() => onNavigate('explorer')}
              className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
            >
              Browse Explorer
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {[
              { label: 'Documents (PDF, Markdown, JSON, CSV)', count: overview?.documents ?? 0 },
              { label: 'Images & Vector Illustrations', count: overview?.images ?? 0 },
              { label: 'Audio Recordings & Transcripts', count: overview?.audio_files ?? 0 },
              { label: 'Video Streams & Keyframes', count: overview?.videos ?? 0 },
              { label: 'Geographical & Map Records', count: overview?.geographical_records ?? 0 },
            ].map((row) => (
              <div key={row.label} className="flex items-center justify-between py-3 text-sm">
                <span className="text-slate-700">{row.label}</span>
                <span className="font-mono font-medium text-slate-900 tabular-nums">{row.count}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => onNavigate('learning')}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Inspect Consolidation
            </button>
            <button
              type="button"
              onClick={() => onNavigate('storage')}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Storage & STM Cache
            </button>
            {!isEmpty && (
              <button
                type="button"
                onClick={onSeedReference}
                disabled={seeding}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {seeding ? 'Loading...' : 'Add Reference Sample'}
              </button>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">Real-Time Brain Event Stream</h3>
              <p className="text-xs text-slate-500">Live WebSocket feed from /ws/brain</p>
            </div>
            <span className={`font-mono text-xs ${wsConnected ? 'text-emerald-700' : 'text-amber-700'}`}>
              {wsConnected ? 'WS Connected' : 'WS Reconnecting'}
            </span>
          </div>

          {events.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              Listening for memory ingestion, link creation, verification, and consolidation events.
            </div>
          ) : (
            <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
              {events.map((ev, idx) => (
                <div key={`${ev.timestamp}-${idx}`} className="flex items-start justify-between gap-4 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium text-slate-900">
                      <span className="font-mono">{ev.type}</span>
                      {ev.source && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-600">{ev.source}</span>
                        </>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-slate-500">{JSON.stringify(ev.payload)}</p>
                  </div>
                  <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
