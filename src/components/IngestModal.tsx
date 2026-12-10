import { useState, type FormEvent } from 'react';
import { X, Upload, FileText } from 'lucide-react';
import { brainApi } from '../api/brainApi';
import type { AccessLevel } from '../../shared/types';

interface IngestModalProps {
  open: boolean;
  userId: string;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const MEMORY_TYPE_OPTIONS = [
  'semantic',
  'episodic',
  'procedural',
  'conversational',
  'personal',
  'educational',
  'technical',
  'business',
  'visual',
  'geographical',
  'media',
];

export function IngestModal({ open, userId, onClose, onSuccess }: IngestModalProps) {
  const [mode, setMode] = useState<'text' | 'file'>('text');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [contentType, setContentType] = useState<'text' | 'event' | 'structured'>('text');
  const [memoryType, setMemoryType] = useState('semantic');
  const [categories, setCategories] = useState('semantic, technical');
  const [tags, setTags] = useState('');
  const [accessLevel, setAccessLevel] = useState<AccessLevel>('private');
  const [retention, setRetention] = useState<'permanent' | 'short_term' | 'transient'>('permanent');
  const [sourceSystem, setSourceSystem] = useState('JAVAR_UI');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const catList = categories
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const tagList = tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      if (mode === 'text') {
        if (!content.trim()) {
          throw new Error('Memory content is required.');
        }
        await brainApi.storeText({
          user_id: userId,
          source: sourceSystem,
          source_system: sourceSystem,
          title: title.trim() || undefined,
          content: content.trim(),
          content_type: contentType,
          memory_type: memoryType,
          memory_types: [memoryType],
          categories: catList.length ? catList : [memoryType],
          tags: tagList,
          access_level: accessLevel,
          retention_policy: retention,
          pinned: retention === 'short_term',
          importance: retention === 'transient' ? 0.45 : 0.85,
          location:
            lat.trim() && lng.trim()
              ? { lat: Number(lat), lng: Number(lng), place_name: title.trim() || 'Recorded Coordinate' }
              : null,
        });
        onSuccess('Memory ingested and indexed.');
      } else {
        if (!file) {
          throw new Error('Select an image, audio, video, document, or map file to upload.');
        }
        const fd = new FormData();
        fd.append('file', file);
        fd.append('user_id', userId);
        fd.append('source', sourceSystem);
        fd.append('title', title.trim() || file.name);
        fd.append('description', content.trim());
        fd.append('memory_type', memoryType);
        fd.append('categories', catList.join(','));
        fd.append('tags', tagList.join(','));
        fd.append('access_level', accessLevel);
        fd.append('retention_policy', retention === 'transient' ? 'short_term' : retention);
        if (lat.trim() && lng.trim()) {
          fd.append('lat', lat.trim());
          fd.append('lng', lng.trim());
        }

        const res = await brainApi.uploadMedia(fd);
        if (res.quarantined) {
          throw new Error(res.quarantine_reason || 'File quarantined by sensory security check.');
        }
        onSuccess(`Multimodal asset "${file.name}" preserved and indexed.`);
      }

      setTitle('');
      setContent('');
      setTags('');
      setFile(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ingestion failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-2xl rounded-lg border border-slate-200 bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">Ingest to Sensory Memory</h2>
            <p className="text-xs text-slate-500">Target Space: {userId} · Preserves original source & provenance</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setMode('text')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'text' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Text / Event / Structured Record
            </button>
            <button
              type="button"
              onClick={() => setMode('file')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              Multimodal File Upload
            </button>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={mode === 'file' ? 'Optional asset title' : 'Short descriptive title'}
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Memory System</label>
              <select
                value={memoryType}
                onChange={(e) => setMemoryType(e.target.value)}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                {MEMORY_TYPE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode === 'file' ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                File (Image, Audio, Video, Document, SVG, GeoJSON/KML)
              </label>
              <input
                type="file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 file:mr-3 file:rounded file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white"
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Content Type</label>
              <select
                value={contentType}
                onChange={(e) => setContentType(e.target.value as 'text' | 'event' | 'structured')}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value="text">Text / Knowledge Fact</option>
                <option value="event">Episodic Event</option>
                <option value="structured">Structured JSON / Configuration</option>
              </select>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {mode === 'file' ? 'Description & Context' : 'Memory Content'}
            </label>
            <textarea
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={
                mode === 'file'
                  ? 'Describe what this media represents for semantic indexing...'
                  : 'Enter factual knowledge, interaction notes, or procedural steps...'
              }
              className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Categories (comma-separated)</label>
              <input
                type="text"
                value={categories}
                onChange={(e) => setCategories(e.target.value)}
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Tags (comma-separated)</label>
              <input
                type="text"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="architecture, q4, project"
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Source System</label>
              <input
                type="text"
                value={sourceSystem}
                onChange={(e) => setSourceSystem(e.target.value)}
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Access Policy</label>
              <select
                value={accessLevel}
                onChange={(e) => setAccessLevel(e.target.value as AccessLevel)}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="private">Private</option>
                <option value="shared">Shared</option>
                <option value="organization">Organization</option>
                <option value="public">Public</option>
                <option value="system">System</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Retention Layer</label>
              <select
                value={retention}
                onChange={(e) => setRetention(e.target.value as 'permanent' | 'short_term' | 'transient')}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="permanent">Long-Term (Permanent)</option>
                <option value="short_term">Short-Term + LTM Cache</option>
                <option value="transient">RAM STM Only (Transient)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Latitude (optional)</label>
              <input
                type="text"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                placeholder="47.3769"
                className="w-full rounded-md border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Longitude (optional)</label>
              <input
                type="text"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                placeholder="8.5417"
                className="w-full rounded-md border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? 'Ingesting...' : 'Store in Brain'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
