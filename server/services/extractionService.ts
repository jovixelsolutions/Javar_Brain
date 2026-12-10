import { GoogleGenAI, Type } from '@google/genai';
import type { ClaimType, ContentType, GeoLocationData } from '../../shared/types.ts';

export interface ExtractedEntity {
  name: string;
  entity_type: 'person' | 'organization' | 'school' | 'place' | 'concept' | 'project' | 'document' | 'event' | 'procedure';
  role?: string;
}

export interface ExtractionOutput {
  entities: ExtractedEntity[];
  suggested_categories: string[];
  suggested_tags: string[];
  claim_type: ClaimType;
  subject_key: string | null;
  extracted_text: string | null;
  transcription: string | null;
  geo_parsed: GeoLocationData | null;
  dimensions: { width: number | null; height: number | null };
  extraction_status: string;
  extraction_error?: string;
}

export class ExtractionService {
  private ai: GoogleGenAI | null = null;

  private getClient(): GoogleGenAI | null {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key === 'MY_GEMINI_API_KEY' || key.trim() === '') {
      return null;
    }
    if (!this.ai) {
      this.ai = new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return this.ai;
  }

  public hasApiKey(): boolean {
    return this.getClient() !== null;
  }

  public parseImageDimensions(buffer: Buffer, mimeType: string): { width: number | null; height: number | null } {
    try {
      // PNG: bytes 16..23 contain big-endian width and height
      if (mimeType === 'image/png' && buffer.length >= 24 && buffer[0] === 0x89 && buffer[1] === 0x50) {
        return {
          width: buffer.readUInt32BE(16),
          height: buffer.readUInt32BE(20),
        };
      }
      // GIF: bytes 6..9 little-endian width & height
      if (mimeType === 'image/gif' && buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'GIF') {
        return {
          width: buffer.readUInt16LE(6),
          height: buffer.readUInt16LE(8),
        };
      }
      // JPEG: scan SOF0/SOF2 markers
      if ((mimeType === 'image/jpeg' || mimeType === 'image/jpg') && buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
        let offset = 2;
        while (offset + 8 < buffer.length) {
          if (buffer[offset] !== 0xff) break;
          const marker = buffer[offset + 1];
          const len = buffer.readUInt16BE(offset + 2);
          if (marker === 0xc0 || marker === 0xc2) {
            return {
              height: buffer.readUInt16BE(offset + 5),
              width: buffer.readUInt16BE(offset + 7),
            };
          }
          offset += 2 + len;
        }
      }
      // SVG: viewBox or width/height attributes
      if (mimeType === 'image/svg+xml') {
        const header = buffer.toString('utf8', 0, Math.min(buffer.length, 4096));
        const vb = header.match(/viewBox\s*=\s*["'][\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)["']/i);
        if (vb) {
          return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
        }
      }
    } catch {
      // Ignore malformed header dimensions
    }
    return { width: null, height: null };
  }

  public parseStructuralText(buffer: Buffer, filename: string, mimeType: string): {
    extractedText: string | null;
    geoParsed: GeoLocationData | null;
  } {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const isTextLike =
      mimeType.startsWith('text/') ||
      ['txt', 'md', 'csv', 'json', 'xml', 'geojson', 'kml', 'svg'].includes(ext) ||
      mimeType.includes('json') ||
      mimeType.includes('xml');

    if (!isTextLike) {
      return { extractedText: null, geoParsed: null };
    }

    const raw = buffer.toString('utf8');
    let geoParsed: GeoLocationData | null = null;

    if (ext === 'geojson' || mimeType === 'application/geo+json' || ext === 'json') {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && (parsed.type === 'Feature' || parsed.type === 'FeatureCollection' || parsed.type === 'Point')) {
          const coords = this.findFirstGeoPoint(parsed);
          if (coords) {
            geoParsed = {
              lat: coords[1],
              lng: coords[0],
              place_name: typeof (parsed as { name?: string }).name === 'string' ? (parsed as { name?: string }).name : filename,
              geojson: parsed,
            };
          }
        }
      } catch {
        // Not valid JSON
      }
    }

    if (ext === 'kml' || mimeType.includes('kml')) {
      const coordMatch = raw.match(/<coordinates>\s*([-\d.]+)\s*,\s*([-\d.]+)/i);
      if (coordMatch) {
        geoParsed = {
          lng: Number(coordMatch[1]),
          lat: Number(coordMatch[2]),
          place_name: filename,
        };
      }
    }

    // For SVG, strip markup tags to extract readable text nodes
    if (ext === 'svg' || mimeType === 'image/svg+xml') {
      const textNodes = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return { extractedText: textNodes || null, geoParsed };
    }

    return {
      extractedText: raw.slice(0, 100_000),
      geoParsed,
    };
  }

  private findFirstGeoPoint(obj: unknown): [number, number] | null {
    if (!obj || typeof obj !== 'object') return null;
    const rec = obj as Record<string, unknown>;
    if (Array.isArray(rec.coordinates) && typeof rec.coordinates[0] === 'number' && typeof rec.coordinates[1] === 'number') {
      return [rec.coordinates[0], rec.coordinates[1]];
    }
    if (rec.geometry) {
      const found = this.findFirstGeoPoint(rec.geometry);
      if (found) return found;
    }
    if (Array.isArray(rec.features)) {
      for (const f of rec.features) {
        const found = this.findFirstGeoPoint(f);
        if (found) return found;
      }
    }
    return null;
  }

  public async extractMetadataAndEntities(params: {
    title: string;
    content: string;
    contentType: ContentType;
    fileBuffer?: Buffer;
    mimeType?: string;
    filename?: string;
  }): Promise<ExtractionOutput> {
    const dimensions =
      params.fileBuffer && params.mimeType
        ? this.parseImageDimensions(params.fileBuffer, params.mimeType)
        : { width: null, height: null };

    const structural =
      params.fileBuffer && params.filename && params.mimeType
        ? this.parseStructuralText(params.fileBuffer, params.filename, params.mimeType)
        : { extractedText: null, geoParsed: null };

    const ai = this.getClient();
    const combinedText = [params.title, params.content, structural.extractedText ?? ''].filter(Boolean).join('\n').trim();

    if (!ai) {
      return {
        entities: [],
        suggested_categories: [],
        suggested_tags: [],
        claim_type: params.contentType === 'event' ? 'episode' : 'fact',
        subject_key: this.deriveDeterministicSubjectKey(params.title, params.content),
        extracted_text: structural.extractedText,
        transcription: null,
        geo_parsed: structural.geoParsed,
        dimensions,
        extraction_status: 'structural_only_no_api_key',
      };
    }

    let transcription: string | null = null;
    let visionDescription: string | null = null;
    let extractionError: string | undefined;

    try {
      // Audio transcription using gemini-3.5-transcribe
      if (params.contentType === 'audio' && params.fileBuffer && params.mimeType) {
        const trResp = await ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.fileBuffer.toString('base64'),
                },
              },
              { text: 'Transcribe this audio verbatim.' },
            ],
          },
        });
        transcription = trResp.text?.trim() ?? null;
      }

      // Image / Illustration descriptive & OCR extraction (not reasoning)
      if (
        (params.contentType === 'image' || params.contentType === 'illustration') &&
        params.fileBuffer &&
        params.mimeType &&
        params.mimeType !== 'image/svg+xml'
      ) {
        const imgResp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.fileBuffer.toString('base64'),
                },
              },
              {
                text: 'Extract a literal visual inventory and any visible OCR text from this asset for memory indexing. Do not speculate or give advice.',
              },
            ],
          },
        });
        visionDescription = imgResp.text?.trim() ?? null;
      }

      const textForClassification = [combinedText, transcription ?? '', visionDescription ?? ''].filter(Boolean).join('\n').slice(0, 12000);
      if (!textForClassification) {
        return {
          entities: [],
          suggested_categories: [],
          suggested_tags: [],
          claim_type: 'asset',
          subject_key: null,
          extracted_text: visionDescription ?? structural.extractedText,
          transcription,
          geo_parsed: structural.geoParsed,
          dimensions,
          extraction_status: 'completed',
        };
      }

      // Structured entity, category, and claim classification ONLY
      const clsResp = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Extract structured indexing metadata from the following memory payload. Do not reason, judge truth, or generate advice.\n\nPAYLOAD:\n${textForClassification}`,
        config: {
          systemInstruction:
            'You are a strict metadata and entity extraction service for a memory database. Extract named entities, categories, keywords, claim_type (fact, opinion, unverified_claim, procedure, episode, asset), and a normalized subject_key (short lowercase canonical topic key). Never answer questions or generate commentary.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              entities: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    entity_type: { type: Type.STRING },
                    role: { type: Type.STRING },
                  },
                },
              },
              suggested_categories: { type: Type.ARRAY, items: { type: Type.STRING } },
              suggested_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
              claim_type: { type: Type.STRING },
              subject_key: { type: Type.STRING },
            },
          },
        },
      });

      const parsed = JSON.parse((clsResp.text ?? '{}').trim()) as {
        entities?: Array<{ name?: string; entity_type?: string; role?: string }>;
        suggested_categories?: string[];
        suggested_tags?: string[];
        claim_type?: string;
        subject_key?: string;
      };

      const validEntityTypes = new Set([
        'person', 'organization', 'school', 'place', 'concept', 'project', 'document', 'event', 'procedure',
      ]);
      const validClaims = new Set(['fact', 'opinion', 'unverified_claim', 'procedure', 'episode', 'asset']);

      const entities: ExtractedEntity[] = (parsed.entities ?? [])
        .filter((e) => typeof e.name === 'string' && e.name.trim().length > 0)
        .slice(0, 20)
        .map((e) => ({
          name: e.name!.trim(),
          entity_type: (validEntityTypes.has(e.entity_type ?? '') ? e.entity_type : 'concept') as ExtractedEntity['entity_type'],
          role: e.role,
        }));

      return {
        entities,
        suggested_categories: (parsed.suggested_categories ?? []).slice(0, 6).map((c) => c.toLowerCase().trim()),
        suggested_tags: (parsed.suggested_tags ?? []).slice(0, 10).map((t) => t.toLowerCase().trim()),
        claim_type: (validClaims.has(parsed.claim_type ?? '') ? parsed.claim_type : 'fact') as ClaimType,
        subject_key: parsed.subject_key?.trim() || this.deriveDeterministicSubjectKey(params.title, params.content),
        extracted_text: visionDescription ?? structural.extractedText,
        transcription,
        geo_parsed: structural.geoParsed,
        dimensions,
        extraction_status: 'completed',
      };
    } catch (err) {
      extractionError = err instanceof Error ? err.message : String(err);
      return {
        entities: [],
        suggested_categories: [],
        suggested_tags: [],
        claim_type: 'fact',
        subject_key: this.deriveDeterministicSubjectKey(params.title, params.content),
        extracted_text: structural.extractedText,
        transcription,
        geo_parsed: structural.geoParsed,
        dimensions,
        extraction_status: 'extraction_failed',
        extraction_error: extractionError,
      };
    }
  }

  public async embedText(text: string): Promise<{ vector: number[]; model: string } | null> {
    const ai = this.getClient();
    if (!ai || !text.trim()) return null;
    try {
      const result = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: text.slice(0, 8000),
      });
      const values = result.embeddings?.[0]?.values;
      if (!values || values.length === 0) return null;
      return { vector: values, model: 'gemini-embedding-2' };
    } catch {
      return null;
    }
  }

  public deriveDeterministicSubjectKey(title: string, content: string): string | null {
    const src = (title || content).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
    const tokens = src.split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
    return tokens.length > 0 ? tokens.join('_') : null;
  }

  public static cosineSimilarity(a: number[], b: number[]): number {
    if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }
}
