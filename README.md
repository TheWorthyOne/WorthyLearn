# WorthyLearn

An MVP for an AI-generated learning site: enter any topic, generate a nested syllabus, expand branches, and view the same structure as a mindmap.

## Features

- Topic-to-course generator
- Adjustable target audience and depth
- Nested modules, objectives, estimated time, difficulty
- Expand any branch with AI
- Mindmap visualization
- Supabase-ready persistence
- Gemini API generation through the OpenAI-compatible endpoint
- Fallback demo generation when no AI key is configured

## Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Fill `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
AI_API_KEY=...
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_MODEL=gemini-3.8-flash
AI_FALLBACK_MODELS=gemini-3.5-flash-lite,gemini-3.1-flash-lite
AI_MAX_TOKENS=8192
```

`AI_API_KEY` is your Gemini API key from Google AI Studio. `GEMINI_API_KEY` also works if `AI_API_KEY` is empty.

## Supabase

Run `supabase/schema.sql` in the Supabase SQL editor to create the `courses` table and RLS policies.

## Notes

This is intentionally not a clone of roadmap.sh or Gajix. It implements the same broad product concept with original UI and code.

