import { useCallback, useEffect, useState } from 'react';
import { Search, Link2, CheckCircle2, AlertTriangle, Trash2, Archive, RotateCcw, Edit3, X } from 'lucide-react';
import { brainApi, type MemoryDetailPayload } from '../api/brainApi';
import type { RetrievalHit, RetrievalQuery } from '../../shared/types';

interface MemoryExplorerSectionProps {
  userId: string;
  onRefreshGlobal: () => void;
  onNotify: (msg: string) => void;
}

export function MemoryExplorerSection({ userId, onRefreshGlobal, onNotify }: MemoryExplorerSectionProps) {
  const [queryText, setQueryText] = useState('');
  const [mode, setMode] = useState<NonNullable<RetrievalQuery['mode']>>('hybrid');
  const [contentTypeFilter, setContentTypeFilter] = useState<string>('all');
  const [memoryTypeFilter, setMemoryTypeFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [geoLat, setGeoLat] = useState('');
  const [geoLng, setGeoLng] = useState('');
  const [includeRelated, setIncludeRelated] = useState(true);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [hits, setHits] = useState<RetrievalHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [semanticAvailable, setSemanticAvailable] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Update & Link forms inside inspector
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editReason, setEditReason] = useState('');

  const [linkTargetId, setLinkTargetId] = useState('');
  const [linkRelType, setLinkRelType] = useState('related_to');
  const [linkEvidence, setLinkEvidence] = useState('');

  const runSearch = useCallback(async () => {
    setLoading(true);
    try {
      const payload: RetrievalQuery = {
        user_id: userId,
        query: queryText.trim() || undefined,
        mode,
        content_type: contentTypeFilter !== 'all' ? (contentTypeFilter as RetrievalQuery['content_type']) : undefined,
        memory_type: memoryTypeFilter !== 'all' ? memoryTypeFilter : undefined,
        date_range: dateFrom || dateTo ? { from: dateFrom || undefined, to: dateTo || undefined } : undefined,
        location:
          geoLat.trim() && geoLng.trim()
            ? { lat: Number(geoLat), lng: Number(geoLng), radius_km: 50 }
            : undefined,
        include_related: includeRelated,
        include_archived: includeArchived,
        limit: 50,
      };
      const res = await brainApi.retrieve(payload);
      setHits(res.hits);
      setSemanticAvailable(res.semantic_available);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setLoading(false);
    }
  }, [userId, queryText, mode, contentTypeFilter, memoryTypeFilter, dateFrom, dateTo, geoLat, geoLng, includeRelated, includeArchived, onNotify]);

  useEffect(() => {
    void runSearch();
  }, [runSearch]);

  const inspectMemory = async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    setEditing(false);
    try {
      const d = await brainApi.getMemoryDetail(id);
      setDetail(d);
      setEditTitle(d.memory.title);
      setEditContent(d.memory.content);
      setEditReason('');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load memory details.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveUpdate = async () => {
    if (!detail) return;
    try {
      await brainApi.updateMemory({
        memory_id: detail.memory.id,
        title: editTitle,
        content: editContent,
        change_reason: editReason || 'Updated via Explorer',
      });
      setEditing(false);
      onNotify('Memory updated (new historical version saved).');
      await inspectMemory(detail.memory.id);
      await runSearch();
      onRefreshGlobal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleVerify = async (status: 'verified' | 'disputed') => {
    if (!detail) return;
    await brainApi.verifyMemory(detail.memory.id, status, status === 'verified' ? 0.98 : 0.3);
    onNotify(`Memory marked as ${status}.`);
    await inspectMemory(detail.memory.id);
    await runSearch();
  };

  const handleCreateLink = async () => {
    if (!detail || !linkTargetId.trim()) return;
    try {
      await brainApi.linkMemories(detail.memory.id, linkTargetId.trim(), linkRelType, linkEvidence.trim() || undefined);
      setLinkTargetId('');
      setLinkEvidence('');
      onNotify('Associative relationship created.');
      await inspectMemory(detail.memory.id);
      onRefreshGlobal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to link memories.');
    }
  };

  const handleDelete = async (id: string) => {
    const res = await brainApi.deleteMemory(id);
    onNotify(`Verifiable deletion complete (${res.receiptId}) · Cleaned: ${res.cleanedLayers.join(', ')}`);
    setSelectedId(null);
    setDetail(null);
    await runSearch();
    onRefreshGlobal();
  };

  const handleArchiveToggle = async () => {
    if (!detail) return;
    await brainApi.archiveMemory(detail.memory.id, detail.memory.archived);
    onNotify(detail.memory.archived ? 'Memory restored.' : 'Memory archived.');
    await inspectMemory(detail.memory.id);
    await runSearch();
  };

  return (
    <div className="space-y-6">
      {/* Retrieval Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
              placeholder="Search memories by keyword, entity, natural description, or memory ID..."
              className="w-full rounded-md border border-slate-200 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as NonNullable<RetrievalQuery['mode']>)}
              aria-label="Retrieval mode"
              className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800"
            >
              <option value="hybrid">Hybrid Retrieval</option>
              <option value="exact">Exact Match</option>
              <option value="fulltext">Full-Text (FTS5 BM25)</option>
              <option value="semantic">Semantic Vector</option>
              <option value="graph">Entity & Relationship Graph</option>
              <option value="spatial">Spatial Radius (50 km)</option>
              <option value="chronological">Chronological Timeline</option>
            </select>

            <button
              type="button"
              onClick={() => void runSearch()}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
            >
              Retrieve
            </button>
          </div>
        </div>

        {/* Facet Filters */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-100 p-1">
            {['all', 'text', 'document', 'image', 'illustration', 'audio', 'video', 'map', 'event'].map((ct) => (
              <button
                key={ct}
                type="button"
                onClick={() => setContentTypeFilter(ct)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  contentTypeFilter === ct ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {ct === 'all' ? 'All Formats' : ct}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <select
              value={memoryTypeFilter}
              onChange={(e) => setMemoryTypeFilter(e.target.value)}
              aria-label="Memory system filter"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="all">All Memory Systems</option>
              <option value="semantic">Semantic</option>
              <option value="episodic">Episodic</option>
              <option value="procedural">Procedural</option>
              <option value="conversational">Conversational</option>
              <option value="personal">Personal</option>
              <option value="educational">Educational</option>
              <option value="visual">Visual</option>
              <option value="geographical">Geographical</option>
            </select>

            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              title="From date"
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-mono text-slate-700"
            />
            <span aria-hidden="true">-</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              title="To date"
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-mono text-slate-700"
            />

            {mode === 'spatial' && (
              <>
                <input
                  type="text"
                  value={geoLat}
                  onChange={(e) => setGeoLat(e.target.value)}
                  placeholder="Lat (47.37)"
                  className="w-24 rounded-md border border-slate-200 px-2 py-1 font-mono text-xs"
                />
                <input
                  type="text"
                  value={geoLng}
                  onChange={(e) => setGeoLng(e.target.value)}
                  placeholder="Lng (8.54)"
                  className="w-24 rounded-md border border-slate-200 px-2 py-1 font-mono text-xs"
                />
              </>
            )}

            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeRelated}
                onChange={(e) => setIncludeRelated(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Expand Graph</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Archived</span>
            </label>
          </div>
        </div>
      </div>

      {/* Results Table + Inspector Split */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className={`${selectedId ? 'xl:col-span-6' : 'xl:col-span-12'} rounded-lg border border-slate-200 bg-white overflow-hidden`}>
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 text-xs text-slate-500">
            <span>
              <strong className="font-mono text-slate-900 tabular-nums">{hits.length}</strong> record(s) retrieved for{' '}
              <span className="font-mono text-slate-700">{userId}</span>
            </span>
            <span className="font-mono">
              Mode: {mode} · {semanticAvailable ? 'Vector + Lexical' : 'Lexical / Structural'}
            </span>
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
              ))}
            </div>
          ) : hits.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No matching memories found for the active filters in {userId}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Memory Title & Metadata</th>
                    <th className="px-4 py-2.5 font-medium">Format / Systems</th>
                    <th className="px-4 py-2.5 font-medium">Match / Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {hits.map((hit) => {
                    const m = hit.memory;
                    const active = selectedId === m.id;
                    return (
                      <tr
                        key={m.id}
                        onClick={() => void inspectMemory(m.id)}
                        className={`cursor-pointer transition-colors ${
                          active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 line-clamp-1">{m.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                            <span className="font-mono">{m.id}</span>
                            <span aria-hidden="true">·</span>
                            <span>{m.source_system}</span>
                            <span aria-hidden="true">·</span>
                            <span>v{m.version}</span>
                            <span aria-hidden="true">·</span>
                            <span>{m.access_level}</span>
                            {hit.stm_cached && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-blue-600 font-medium">STM Hot</span>
                              </>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          <div>{m.content_type}</div>
                          <div className="text-[11px] text-slate-400">{m.memory_types.join(', ')}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-800">{hit.match_type}</div>
                          <div
                            className={`text-[11px] ${
                              m.verification_status === 'verified'
                                ? 'text-emerald-700'
                                : m.verification_status === 'disputed'
                                  ? 'text-red-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {m.verification_status}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-700 tabular-nums">
                          {hit.relevance_score.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Memory & Knowledge Graph Inspector */}
        {selectedId && (
          <div className="xl:col-span-6 rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {detail ? detail.memory.title : 'Loading Record...'}
                </h3>
                {detail && (
                  <p className="font-mono text-[11px] text-slate-500">
                    {detail.memory.id} · Owner {detail.memory.owner_id} · Supplier {detail.memory.supplier_module}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close inspector"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="p-6 text-xs text-slate-500">Loading memory provenance, media, versions, and graph...</div>
            ) : (
              <div className="space-y-6 p-5 text-xs">
                {/* Action Bar */}
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4">
                  <button
                    type="button"
                    onClick={() => setEditing(!editing)}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    {editing ? 'Cancel Edit' : 'Update (New Version)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleVerify('verified')}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1.5 font-medium text-emerald-700 hover:bg-emerald-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Verify Fact
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleVerify('disputed')}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1.5 font-medium text-amber-700 hover:bg-amber-50"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Mark Disputed
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleArchiveToggle()}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {detail.memory.archived ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                    {detail.memory.archived ? 'Restore' : 'Archive'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(detail.memory.id)}
                    className="ml-auto inline-flex items-center gap-1.5 rounded border border-red-200 px-2.5 py-1.5 font-medium text-red-700 hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Verifiable Delete
                  </button>
                </div>

                {/* Edit Form or Content Body */}
                {editing ? (
                  <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900"
                    />
                    <textarea
                      rows={4}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900"
                    />
                    <input
                      type="text"
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      placeholder="Change reason (recorded in version history)"
                      className="w-full rounded border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveUpdate()}
                      className="rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700"
                    >
                      Save Version {detail.memory.version + 1}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="whitespace-pre-wrap rounded-md border border-slate-100 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800">
                      {detail.memory.content}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-500">
                      <span>Claim: <strong className="text-slate-700">{detail.memory.claim_type}</strong></span>
                      <span aria-hidden="true">·</span>
                      <span>Frequency: <strong className="font-mono text-slate-700">{detail.memory.claim_frequency}</strong></span>
                      <span aria-hidden="true">·</span>
                      <span>Categories: <strong className="text-slate-700">{detail.memory.categories.join(', ')}</strong></span>
                      <span aria-hidden="true">·</span>
                      <span>Tags: <strong className="text-slate-700">{detail.memory.tags.join(', ') || 'none'}</strong></span>
                    </div>
                  </div>
                )}

                {/* Multimodal Media Assets Preview */}
                {detail.media_assets.length > 0 && (
                  <div className="space-y-3">
                    <h4 className="font-display font-semibold text-slate-900">Preserved Multimodal Assets</h4>
                    {detail.media_assets.map((asset) => {
                      const srcUrl = brainApi.mediaUrl(asset.id);
                      return (
                        <div key={asset.id} className="space-y-2 rounded-md border border-slate-200 p-3">
                          <div className="flex items-center justify-between text-slate-600">
                            <span className="font-medium text-slate-900">{asset.filename}</span>
                            <span className="font-mono">
                              {asset.mime_type} · {(asset.byte_size / 1024).toFixed(1)} KB · SHA256:{asset.sha256.slice(0, 10)}
                            </span>
                          </div>
                          {(asset.modality === 'image' || asset.modality === 'illustration') && (
                            <img
                              src={srcUrl}
                              alt={asset.filename}
                              referrerPolicy="no-referrer"
                              className="max-h-56 rounded border border-slate-100 bg-slate-50 object-contain"
                            />
                          )}
                          {asset.modality === 'audio' && <audio controls src={srcUrl} className="w-full" />}
                          {asset.modality === 'video' && <video controls src={srcUrl} className="max-h-56 w-full rounded" />}
                          {asset.extracted_text && (
                            <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-2.5 font-mono text-[11px] text-slate-700">
                              {asset.extracted_text}
                            </div>
                          )}
                          {asset.transcription && (
                            <div className="rounded bg-slate-50 p-2.5 text-slate-700">
                              <strong>Audio Transcription:</strong> {asset.transcription}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Geographical Coordinate Preview */}
                {detail.memory.lat !== null && detail.memory.lng !== null && (
                  <div className="rounded-md border border-slate-200 p-3">
                    <div className="flex items-center justify-between">
                      <h4 className="font-display font-semibold text-slate-900">Geographical Spatial Anchor</h4>
                      <span className="font-mono text-slate-600 tabular-nums">
                        {detail.memory.lat.toFixed(4)}, {detail.memory.lng.toFixed(4)}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-600">
                      {detail.memory.location?.place_name || detail.memory.location?.address || 'Geo-indexed coordinate'}
                    </p>
                  </div>
                )}

                {/* Associative Knowledge Graph SVG + Link Creator */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="font-display font-semibold text-slate-900">
                      Associative Knowledge Graph ({detail.links.length} links · {detail.entities.length} entities)
                    </h4>
                  </div>

                  {(detail.links.length > 0 || detail.entities.length > 0) && (
                    <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
                      <svg viewBox="0 0 460 190" className="w-full h-44">
                        {/* Center Node */}
                        <circle cx="230" cy="95" r="24" fill="#2563EB" />
                        <text x="230" y="99" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontWeight="600">
                          {detail.memory.id.slice(0, 10)}
                        </text>

                        {detail.links.slice(0, 6).map((lnk, idx) => {
                          const angle = (idx / Math.max(detail.links.slice(0, 6).length, 1)) * Math.PI * 2 - Math.PI / 2;
                          const nx = 230 + Math.cos(angle) * 145;
                          const ny = 95 + Math.sin(angle) * 65;
                          const otherId =
                            lnk.source_memory_id === detail.memory.id ? lnk.target_memory_id : lnk.source_memory_id;
                          const otherTitle =
                            lnk.source_memory_id === detail.memory.id ? lnk.target_title : lnk.source_title;
                          const isConflict = lnk.relationship_type === 'contradicts';
                          return (
                            <g
                              key={lnk.id}
                              onClick={() => void inspectMemory(otherId)}
                              className="cursor-pointer"
                            >
                              <line
                                x1="230"
                                y1="95"
                                x2={nx}
                                y2={ny}
                                stroke={isConflict ? '#DC2626' : '#94A3B8'}
                                strokeWidth="1.5"
                                strokeDasharray={isConflict ? '4 2' : undefined}
                              />
                              <text
                                x={(230 + nx) / 2}
                                y={(95 + ny) / 2 - 4}
                                textAnchor="middle"
                                fill={isConflict ? '#DC2626' : '#475569'}
                                fontSize="8"
                              >
                                {lnk.relationship_type}
                              </text>
                              <circle
                                cx={nx}
                                cy={ny}
                                r="16"
                                fill="#FFFFFF"
                                stroke={isConflict ? '#DC2626' : '#334155'}
                                strokeWidth="1.5"
                              />
                              <text x={nx} y={ny + 26} textAnchor="middle" fill="#0F172A" fontSize="8.5" fontWeight="500">
                                {(otherTitle || otherId).slice(0, 22)}
                              </text>
                            </g>
                          );
                        })}
                      </svg>
                    </div>
                  )}

                  {detail.entities.length > 0 && (
                    <div className="text-slate-600">
                      <span className="font-medium text-slate-800">Extracted Entities: </span>
                      {detail.entities.map((e) => `${e.canonical_name} (${e.entity_type})`).join(' · ')}
                    </div>
                  )}

                  {/* Manual Link Builder */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={linkTargetId}
                      onChange={(e) => setLinkTargetId(e.target.value)}
                      placeholder="Target MEM_... ID"
                      className="w-40 rounded border border-slate-200 px-2.5 py-1.5 font-mono text-xs"
                    />
                    <select
                      value={linkRelType}
                      onChange={(e) => setLinkRelType(e.target.value)}
                      className="rounded border border-slate-200 bg-white px-2 py-1.5 text-xs"
                    >
                      <option value="related_to">related_to</option>
                      <option value="entity_link">entity_link</option>
                      <option value="derived_from">derived_from</option>
                      <option value="updates">updates</option>
                      <option value="contradicts">contradicts</option>
                      <option value="part_of">part_of</option>
                      <option value="located_at">located_at</option>
                    </select>
                    <input
                      type="text"
                      value={linkEvidence}
                      onChange={(e) => setLinkEvidence(e.target.value)}
                      placeholder="Evidence note"
                      className="flex-1 rounded border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateLink()}
                      className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      Link
                    </button>
                  </div>
                </div>

                {/* Preserved Conflicts */}
                {detail.conflicts.length > 0 && (
                  <div className="rounded-md border border-red-200 bg-red-50/50 p-3 space-y-1">
                    <h4 className="font-display font-semibold text-red-800">Preserved Conflicting Claims</h4>
                    {detail.conflicts.map((c) => (
                      <p key={c.id} className="text-red-700">
                        {c.subject_key}: {c.reason} ({c.resolution_status})
                      </p>
                    ))}
                  </div>
                )}

                {/* Historical Version Timeline */}
                <div className="space-y-2">
                  <h4 className="font-display font-semibold text-slate-900">Version History ({detail.versions.length})</h4>
                  <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
                    {detail.versions.map((v) => (
                      <div key={v.id} className="px-3 py-2">
                        <div className="flex items-center justify-between text-slate-700">
                          <span className="font-mono font-medium">v{v.version} · {v.changed_by}</span>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {new Date(v.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="mt-0.5 text-slate-600">{v.change_reason || 'Recorded snapshot'}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
