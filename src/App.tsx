import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Brain,
  Database,
  FolderSearch,
  HardDrive,
  LogOut,
  Plus,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { brainApi, type AuthUserProfile, type BrainOverview } from './api/brainApi';
import { ApiConsoleSection } from './components/ApiConsoleSection';
import { AuthGate } from './components/AuthGate';
import { IngestModal } from './components/IngestModal';
import { LearningActivitySection } from './components/LearningActivitySection';
import { MemoryExplorerSection } from './components/MemoryExplorerSection';
import { OverviewSection } from './components/OverviewSection';
import { SecurityUsersSection } from './components/SecurityUsersSection';
import { StorageSection } from './components/StorageSection';
import type { CommandEnvelope } from '../shared/types';

type NavTab = 'overview' | 'explorer' | 'storage' | 'learning' | 'api' | 'security';

interface LiveEventItem {
  type: string;
  timestamp: string;
  source?: string;
  payload: Record<string, unknown>;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Brain }> = [
  { id: 'overview', label: 'Memory Overview', icon: Database },
  { id: 'explorer', label: 'Memory Explorer', icon: FolderSearch },
  { id: 'storage', label: 'Storage Management', icon: HardDrive },
  { id: 'learning', label: 'Learning Activity', icon: Activity },
  { id: 'api', label: 'API & Commands', icon: Terminal },
  { id: 'security', label: 'Security & Account', icon: ShieldCheck },
];

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [hasAccount, setHasAccount] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUserProfile | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [overview, setOverview] = useState<BrainOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [wsConnected, setWsConnected] = useState(false);
  const [events, setEvents] = useState<LiveEventItem[]>([]);
  const wsRef = useRef<WebSocket | null>(null);

  const activeUserId = currentUser?.user_id ?? 'USER_001';

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 5000);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await brainApi.getAuthStatus();
      setHasAccount(status.has_account);
      if (status.authenticated && status.user) {
        setCurrentUser(status.user);
      } else {
        setCurrentUser(null);
        setAuthToken(null);
      }
    } catch {
      setCurrentUser(null);
      setAuthToken(null);
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
    return brainApi.onUnauthorized(() => {
      setCurrentUser(null);
      setAuthToken(null);
      setHasAccount(true);
      wsRef.current?.close();
    });
  }, [refreshAuthStatus]);

  const refreshOverview = useCallback(async () => {
    if (!brainApi.getToken()) return;
    try {
      const res = await brainApi.getOverview();
      setOverview(res.overview);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load Brain overview.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (!currentUser || !authToken) {
      wsRef.current?.close();
      setWsConnected(false);
      return;
    }

    let closed = false;
    setLoading(true);
    void refreshOverview();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/brain?token=${encodeURIComponent(authToken)}`);
    wsRef.current = ws;

    ws.onopen = () => {
      if (!closed) setWsConnected(true);
    };
    ws.onclose = () => {
      if (!closed) setWsConnected(false);
    };
    ws.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        setEvents((prev) => [
          {
            type: String(data.type ?? 'event'),
            timestamp: String(data.timestamp ?? new Date().toISOString()),
            source: data.source ? String(data.source) : undefined,
            payload: (data.payload as Record<string, unknown>) ?? data,
          },
          ...prev.slice(0, 39),
        ]);
        if (String(data.type).startsWith('memory:') || data.type === 'consolidation:completed') {
          void refreshOverview();
        }
      } catch {
        // Ignore malformed WS message
      }
    };

    return () => {
      closed = true;
      ws.close();
    };
  }, [currentUser, authToken, refreshOverview]);

  const handleAuthenticated = (user: AuthUserProfile, token: string) => {
    setHasAccount(true);
    setCurrentUser(user);
    setAuthToken(token);
  };

  const handleSignOut = async () => {
    await brainApi.signOut();
    wsRef.current?.close();
    setCurrentUser(null);
    setAuthToken(null);
    setOverview(null);
    setEvents([]);
  };

  const handleSeedReference = async () => {
    setSeeding(true);
    try {
      const res = await brainApi.seedReference(activeUserId);
      notify(`Loaded ${res.created_memories.length} multimodal reference records into ${activeUserId}.`);
      await refreshOverview();
    } finally {
      setSeeding(false);
    }
  };

  const handleWsDispatch = (envelope: CommandEnvelope) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(envelope));
    }
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-xs text-slate-500">
        Verifying Javar AI Brain session...
      </div>
    );
  }

  if (!currentUser || !authToken) {
    return <AuthGate hasAccount={hasAccount} onAuthenticated={handleAuthenticated} />;
  }

  const currentTitle = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Memory Overview';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:flex lg:flex-col">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-6">
          <Brain className="h-5 w-5 text-blue-600 shrink-0" />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Javar AI Brain
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-4" aria-label="Dashboard sections">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500 space-y-1">
          <div className="font-medium text-slate-700">{currentUser.display_name}</div>
          <div className="truncate text-[11px]">{currentUser.email}</div>
          <div className="pt-1 text-[11px] text-slate-400">Postgres-Compliant + Python API</div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-8 border-b border-slate-200 bg-white px-6">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="font-display font-semibold text-slate-900 whitespace-nowrap lg:hidden">Javar AI Brain</span>
            <span className="text-slate-400 hidden lg:inline whitespace-nowrap">Javar AI Brain</span>
            <span className="text-slate-300 hidden lg:inline" aria-hidden="true">/</span>
            <h1 className="font-display font-semibold text-slate-900 truncate">{currentTitle}</h1>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => setIngestOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Ingest Memory
            </button>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>

            <img
              src="/src/assets/images/avatar_admin_architect_1796890640285.jpg"
              alt={currentUser.display_name}
              referrerPolicy="no-referrer"
              className="h-8 w-8 rounded-full border border-slate-200 object-cover shrink-0"
            />
          </div>
        </header>

        <div className="flex overflow-x-auto border-b border-slate-200 bg-white px-4 py-2 gap-2 lg:hidden">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                activeTab === item.id ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {toast && (
          <div className="border-b border-blue-200 bg-blue-50 px-6 py-2.5 text-xs font-medium text-blue-900 flex items-center justify-between">
            <span>{toast}</span>
            <button type="button" onClick={() => setToast(null)} className="text-blue-700 hover:underline">
              Dismiss
            </button>
          </div>
        )}

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-6">
          {activeTab === 'overview' && (
            <OverviewSection
              overview={overview}
              loading={loading}
              wsConnected={wsConnected}
              events={events}
              onSeedReference={() => void handleSeedReference()}
              seeding={seeding}
              onOpenIngest={() => setIngestOpen(true)}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          )}
          {activeTab === 'explorer' && (
            <MemoryExplorerSection
              userId={activeUserId}
              onRefreshGlobal={() => void refreshOverview()}
              onNotify={notify}
            />
          )}
          {activeTab === 'storage' && (
            <StorageSection
              userId={activeUserId}
              onNotify={notify}
              onRefreshGlobal={() => void refreshOverview()}
            />
          )}
          {activeTab === 'learning' && (
            <LearningActivitySection
              onNotify={notify}
              onRefreshGlobal={() => void refreshOverview()}
            />
          )}
          {activeTab === 'api' && (
            <ApiConsoleSection
              userId={activeUserId}
              wsDispatch={handleWsDispatch}
              wsConnected={wsConnected}
              onRefreshGlobal={() => void refreshOverview()}
            />
          )}
          {activeTab === 'security' && (
            <SecurityUsersSection
              currentUser={currentUser}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <IngestModal
        open={ingestOpen}
        userId={activeUserId}
        onClose={() => setIngestOpen(false)}
        onSuccess={(msg) => {
          notify(msg);
          void refreshOverview();
        }}
      />
    </div>
  );
}
