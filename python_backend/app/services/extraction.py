from __future__ import annotations

import json
import re
from typing import Any

try:
    from google import genai
    from google.genai import types
except ImportError:  # pragma: no cover - optional in stdlib test sandbox
    genai = None  # type: ignore[assignment]
    types = None  # type: ignore[assignment]


class GeminiExtractionService:
    """Strictly handles structured fact/entity extraction and vector embeddings (no reasoning)."""

    def __init__(self, api_key: str) -> None:
        self.api_key = api_key.strip()
        self.client = genai.Client(api_key=self.api_key) if (self.api_key and genai is not None) else None

    def has_api_key(self) -> bool:
        return bool(self.api_key)

    def extract_text_structure(self, title: str, content: str) -> dict[str, Any]:
        if not self.client or not types:
            return self._heuristic_extract(title, content)

        try:
            prompt = (
                "Extract structured metadata, entities, tags, and an optional subject_key "
                "from this memory record without answering any questions.\n"
                f"Title: {title}\nContent: {content[:4000]}"
            )
            response = self.client.models.generate_content(
                model="gemini-4-hydrogen",
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                ),
            )
            parsed = json.loads(response.text or "{}")
            return parsed if isinstance(parsed, dict) else self._heuristic_extract(title, content)
        except Exception:
            return self._heuristic_extract(title, content)

    def generate_embedding(self, text: str) -> list[float] | None:
        if not self.client:
            return None
        try:
            res = self.client.models.embed_content(
                model="gemini-embedding-2",
                contents=text[:8000],
            )
            if res.embeddings and res.embeddings[0].values:
                return list(res.embeddings[0].values)
        except Exception:
            return None
        return None

    @staticmethod
    def _heuristic_extract(title: str, content: str) -> dict[str, Any]:
        words = re.findall(r"\b[A-Z][a-zA-Z0-9_-]{2,}\b", f"{title} {content}")
        unique_entities = []
        seen = set()
        for w in words:
            if w.lower() not in seen:
                seen.add(w.lower())
                unique_entities.append({"name": w, "type": "concept"})
        return {
            "entities": unique_entities[:8],
            "tags": [w.lower() for w in unique_entities[:5]],
        }
