# Javar AI Ecosystem — External Module Integration Examples

All external modules authenticate via `Authorization: Bearer <API_KEY>` (provisioned in the **Security & Keys** tab).

## 1. Javar AI Thinking Engine (TypeScript SDK)

The Thinking Engine requests knowledge & episodic context from the Brain before performing reasoning:

```ts
import { JavarBrainClient } from '../sdk/javarBrainClient';

const brain = new JavarBrainClient({
  baseUrl: 'http://localhost:3000',
  apiKey: process.env.JAVAR_THINKING_API_KEY!,
  sourceModule: 'JAVAR_THINKING_ENGINE',
});

// Retrieve factual & relational context about Horizon STEM Academy
const context = await brain.retrieve({
  user_id: 'USER_001',
  query: 'Horizon STEM Academy',
  mode: 'hybrid',
  include_related: true,
  limit: 10,
});

// Store a newly established user preference via standardized Command Envelope
await brain.executeCommand({
  command_id: `CMD_${Date.now()}`,
  operation: 'STORE',
  user_id: 'USER_001',
  payload: {
    title: 'Preferred Report Format',
    content_type: 'text',
    memory_type: 'personal',
    categories: ['personal', 'procedural'],
    content: 'User prefers concise executive summaries with source citations.',
    tags: ['preference', 'reporting'],
  },
  permissions: { access: 'private' },
});
```

## 2. Javar AI Voice Engine (Audio Upload + Transcript)

```bash
curl -X POST http://localhost:3000/api/v1/media/upload \
  -H "Authorization: Bearer $JAVAR_VOICE_API_KEY" \
  -F "file=@meeting_clip.mp3" \
  -F "user_id=USER_001" \
  -F "source=JAVAR_VOICE_ENGINE" \
  -F "memory_type=episodic" \
  -F "categories=episodic,conversational" \
  -F "title=Morning Architecture Voice Memo"
```

## 3. Javar AI Character Engine (Asset & Config Storage)

```bash
curl -X POST http://localhost:3000/api/v1/command \
  -H "Authorization: Bearer $JAVAR_CHAR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "command_id": "CMD_CHAR_001",
    "source": "JAVAR_CHARACTER_ENGINE",
    "operation": "STORE",
    "user_id": "USER_001",
    "payload": {
      "title": "Avatar Neutral Expression Rig",
      "content_type": "structured",
      "memory_type": "application",
      "categories": ["application", "visual"],
      "content": "{\"rig\":\"mk4\",\"blink_interval_ms\":3400,\"posture\":\"attentive\"}",
      "tags": ["character-rig", "mk4"]
    },
    "permissions": { "access": "shared" }
  }'
```

## 4. Real-Time WebSocket Subscription

```ts
const ws = new WebSocket('ws://localhost:3000/ws/brain?apiKey=' + encodeURIComponent(API_KEY));
ws.onmessage = (evt) => {
  const event = JSON.parse(evt.data);
  console.log('Brain event:', event.type, event.payload);
};
```
