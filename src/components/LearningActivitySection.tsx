import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { brainApi } from '../api/brainApi';

interface LearningActivitySectionProps {
  onNotify: (msg: string) => void;
  onRefreshGlobal: () => void;
}

export function LearningActivitySection({ onNotify, onRefreshGlobal }: LearningActivitySectionProps) {
  const [sensoryQueue, setSensoryQueue] = useState<Array<Record<string, unknown>>>([]);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [conflicts, setConflicts] = useState<Array<Record<string, unknown>>>([]);
  const [duplicates, setDuplicates] = useState<Array<Record<string, unknown>>>([]);
  const [running, setRunning] = useState(false);

  const loadActivity = useCallback(async () => {
    const res = await brainApi.getActivity();
    setSensoryQueue(res.sensory_queue);
    setRuns(res.consolidation_runs);
    setConflicts(res.conflicts);
    setDuplicates(res.duplicates);
  }, []);

  useEffect(() => {
    void loadActivity();
  }, [loadActivity]);

  const handleRunConsolidation = async () => {
    setRunning(true);
    try {
      await brainApi.consolidate('manual');
      onNotify('Memory consolidation cycle completed.');
      await loadActivity();
      onRefreshGlobal();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900">Learning & Consolidation Pipeline</h3>
          <p className="text-xs text-slate-500">
            Promotes working STM memories, links canonical entities, flags duplicates, and preserves conflicting claims with source provenance
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleRunConsolidation()}
          disabled={running}
          className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Consolidating...' : 'Run Consolidation Now'}
        </button>
      </div>

      {/* Preserved Conflicting Records */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h4 className="font-display text-sm font-semibold text-slate-900">
            Preserved Conflicting Claims ({conflicts.length})
          </h4>
          <span className="text-xs text-slate-500">Rule 5: Conflicting claims are never silently overwritten</span>
        </div>

        {conflicts.length === 0 ? (
          <p className="py-4 text-xs text-slate-500">No conflicting assertions recorded.</p>
        ) : (
          <div className="space-y-4">
            {conflicts.map((c) => (
              <div key={String(c.id)} className="rounded-md border border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-medium text-slate-900">Subject: {String(c.subject_key)}</span>
                  <span className="font-mono text-amber-700">{String(c.resolution_status)}</span>
                </div>
                <p className="text-xs text-slate-600">{String(c.reason)}</p>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                  <div className="rounded bg-slate-50 p-3">
                    <div className="font-mono text-[11px] text-slate-500">
                      Source A: {String(c.memory_a_source)} · {String(c.memory_a_id)}
                    </div>
                    <div className="mt-1 font-medium text-slate-900">{String(c.memory_a_content)}</div>
                  </div>
                  <div className="rounded bg-slate-50 p-3">
                    <div className="font-mono text-[11px] text-slate-500">
                      Source B: {String(c.memory_b_source)} · {String(c.memory_b_id)}
                    </div>
                    <div className="mt-1 font-medium text-slate-900">{String(c.memory_b_content)}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Consolidation Run History + Sensory Queue */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h4 className="font-display text-sm font-semibold text-slate-900">Consolidation Runs ({runs.length})</h4>
          </div>
          {runs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No consolidation runs executed yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Run / Trigger</th>
                    <th className="px-4 py-2 text-right font-medium">Promoted</th>
                    <th className="px-4 py-2 text-right font-medium">Linked</th>
                    <th className="px-4 py-2 text-right font-medium">Dupes</th>
                    <th className="px-4 py-2 text-right font-medium">Conflicts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {runs.map((r) => (
                    <tr key={String(r.id)}>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-slate-900">{String(r.trigger_type)}</div>
                        <div className="font-mono text-[11px] text-slate-400">
                          {new Date(String(r.completed_at)).toLocaleTimeString()}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(r.promoted_count)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(r.linked_count)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(r.duplicates_found)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(r.conflicts_flagged)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h4 className="font-display text-sm font-semibold text-slate-900">
              Sensory Input Queue & Duplicate Detections ({sensoryQueue.length} / {duplicates.length})
            </h4>
          </div>
          {sensoryQueue.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No sensory inputs recorded yet.</div>
          ) : (
            <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {sensoryQueue.map((s) => (
                <div key={String(s.id)} className="px-4 py-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-900">
                      {String(s.source_system)} · {String(s.input_format)}
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        s.validation_status === 'quarantined' ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {String(s.validation_status)} / {String(s.processing_status)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-slate-500">{String(s.payload_summary || s.error_message || '')}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
