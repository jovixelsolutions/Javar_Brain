import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { brainApi } from '../api/brainApi';
import type { CommandEnvelope } from '../../shared/types';

interface ApiConsoleSectionProps {
  userId: string;
  wsDispatch?: (envelope: CommandEnvelope) => void;
  wsConnected: boolean;
  onRefreshGlobal: () => void;
}

const PRESETS: Array<{ label: string; make: (userId: string) => CommandEnvelope }> = [
  {
    label: 'Thinking Engine · STORE Fact',
    make: (userId) => ({
      command_id: `CMD_${Date.now()}`,
      source: 'JAVAR_THINKING_ENGINE',
      operation: 'STORE',
      timestamp: new Date().toISOString(),
      user_id: userId,
      payload: {
        title: 'Python Language Definition',
        content_type: 'text',
        memory_type: 'semantic',
        categories: ['technical', 'educational'],
        content: 'Python is a high-level, interpreted programming language designed for readability.',
        tags: ['python', 'programming'],
      },
      permissions: { access: 'private' },
    }),
  },
  {
    label: 'Thinking Engine · RETRIEVE Context',
    make: (userId) => ({
      command_id: `CMD_${Date.now()}`,
      source: 'JAVAR_THINKING_ENGINE',
      operation: 'RETRIEVE',
      timestamp: new Date().toISOString(),
      user_id: userId,
      payload: {
        query: 'Horizon',
        mode: 'hybrid',
        include_related: true,
        limit: 10,
      },
    }),
  },
  {
    label: 'Voice Engine · STORE Episode',
    make: (userId) => ({
      command_id: `CMD_${Date.now()}`,
      source: 'JAVAR_VOICE_ENGINE',
      operation: 'STORE',
      timestamp: new Date().toISOString(),
      user_id: userId,
      payload: {
        title: 'Voice Interaction: Schedule Reminder',
        content_type: 'event',
        memory_type: 'episodic',
        categories: ['episodic', 'conversational'],
        content: 'User spoke: Remind the engineering team about Friday architecture sync at 10:00 UTC.',
        tags: ['voice', 'schedule'],
      },
      permissions: { access: 'private' },
    }),
  },
  {
    label: 'Character Engine · STORE Rig Config',
    make: (userId) => ({
      command_id: `CMD_${Date.now()}`,
      source: 'JAVAR_CHARACTER_ENGINE',
      operation: 'STORE',
      timestamp: new Date().toISOString(),
      user_id: userId,
      payload: {
        title: 'Companion Attentive Expression Preset',
        content_type: 'structured',
        memory_type: 'application',
        categories: ['application', 'visual'],
        content: JSON.stringify({ rig: 'mk4', gaze: 'steady', smile_weight: 0.25, head_tilt_deg: 3 }),
        tags: ['character', 'rig-config'],
      },
      permissions: { access: 'shared' },
    }),
  },
];

export function ApiConsoleSection({ userId, wsDispatch, wsConnected, onRefreshGlobal }: ApiConsoleSectionProps) {
  const [commandJson, setCommandJson] = useState(() => JSON.stringify(PRESETS[0].make(userId), null, 2));
  const [transport, setTransport] = useState<'rest' | 'ws'>('rest');
  const [responseText, setResponseText] = useState<string>('');
  const [sending, setSending] = useState(false);

  const [clients, setClients] = useState<Array<Record<string, unknown>>>([]);
  const [apiLogs, setApiLogs] = useState<Array<Record<string, unknown>>>([]);

  const loadData = useCallback(async () => {
    const [kRes, lRes] = await Promise.all([brainApi.getKeys(), brainApi.getLogs()]);
    setClients(kRes.clients);
    setApiLogs(lRes.api_logs);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleDispatch = async () => {
    setSending(true);
    try {
      const parsed = JSON.parse(commandJson) as CommandEnvelope;
      if (transport === 'ws' && wsDispatch && wsConnected) {
        wsDispatch(parsed);
        setResponseText(JSON.stringify({ dispatched_via: 'WebSocket (/ws/brain)', command_id: parsed.command_id }, null, 2));
      } else {
        const res = await brainApi.executeCommand(parsed);
        setResponseText(JSON.stringify(res, null, 2));
      }
      onRefreshGlobal();
      await loadData();
    } catch (err) {
      setResponseText(JSON.stringify({ status: 'ERROR', message: err instanceof Error ? err.message : 'Invalid JSON' }, null, 2));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Interactive Command Workbench */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">Command Envelope Workbench</h3>
              <p className="text-xs text-slate-500">Dispatch standardized commands to POST /api/v1/command or /ws/brain</p>
            </div>
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setTransport('rest')}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  transport === 'rest' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                REST API
              </button>
              <button
                type="button"
                onClick={() => setTransport('ws')}
                disabled={!wsConnected}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  transport === 'ws' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                } disabled:opacity-40`}
              >
                WebSocket
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setCommandJson(JSON.stringify(p.make(userId), null, 2))}
                className="rounded border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
              >
                {p.label}
              </button>
            ))}
          </div>

          <textarea
            rows={12}
            value={commandJson}
            onChange={(e) => setCommandJson(e.target.value)}
            className="w-full rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
          />

          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] text-slate-500">Endpoint: /api/v1/command</span>
            <button
              type="button"
              onClick={() => void handleDispatch()}
              disabled={sending}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? 'Executing...' : 'Execute Command'}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 lg:col-span-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">Command Response & Registered Modules</h3>
          <pre className="h-52 overflow-auto rounded-md border border-slate-200 bg-slate-900 p-3 font-mono text-[11px] text-slate-100">
            {responseText || '// Execute a command envelope to inspect the Brain response payload.'}
          </pre>

          <div className="border-t border-slate-100 pt-3">
            <h4 className="text-xs font-semibold text-slate-800 mb-2">Connected External Modules ({clients.length})</h4>
            <div className="divide-y divide-slate-100 text-xs">
              {clients.map((c) => (
                <div key={String(c.id)} className="flex items-center justify-between py-2">
                  <div>
                    <div className="font-medium text-slate-900">{String(c.name)}</div>
                    <div className="font-mono text-[11px] text-slate-500">{String(c.module_type)} · {String(c.key_prefix)}...</div>
                  </div>
                  <span className={`font-mono text-[11px] ${c.active ? 'text-emerald-700' : 'text-red-600'}`}>
                    {c.active ? 'Active' : 'Revoked'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* API Request History */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h4 className="font-display text-sm font-semibold text-slate-900">API Request & Command Logs</h4>
        </div>
        <div className="max-h-72 overflow-x-auto overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Method / Path</th>
                <th className="px-4 py-2 font-medium">Source Module</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 text-right font-medium">Latency</th>
                <th className="px-4 py-2 text-right font-medium">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {apiLogs.map((l) => (
                <tr key={String(l.id)} className="hover:bg-slate-50">
                  <td className="px-4 py-2 text-slate-900">
                    {String(l.method)} {String(l.path)}
                  </td>
                  <td className="px-4 py-2 text-slate-600">{String(l.source_module || '—')}</td>
                  <td className={`px-4 py-2 ${Number(l.status_code) >= 400 ? 'text-red-700' : 'text-emerald-700'}`}>
                    {Number(l.status_code)}
                  </td>
                  <td className="px-4 py-2 text-right text-slate-600 tabular-nums">{Number(l.duration_ms)} ms</td>
                  <td className="px-4 py-2 text-right text-slate-400 tabular-nums">
                    {new Date(String(l.created_at)).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
