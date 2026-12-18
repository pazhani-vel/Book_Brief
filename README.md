# BookBrief / Easy Read

A local-first book learning app. Upload a text-based PDF, read it in the browser, learn from extracted sections, ask book-grounded questions, listen with browser speech, take AI-generated learning checks, and keep page progress and bookmarks in SQLite.

## Requirements

- Python 3.10+
- Node.js 20+
- A Groq API key for AI explanations, tutor answers, and quizzes

## Start the backend

In PowerShell:

```powershell
cd "C:\Users\Pazhani vel B\OneDrive\Desktop\Infinix\Easy_read\backend"
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Set `GROQ_API_KEY` in `backend\.env`. Optionally change `GROQ_MODEL`, upload size, data directory, or frontend origin there. The key is read only by the backend and is never sent to the browser. The default model is `openai/gpt-oss-120b`.

```powershell
uvicorn main:app --reload
```

The API starts at `http://localhost:8000`; interactive API documentation is available at `/docs` and its health check is `/api/health`. On first start it creates `backend\data\easy_read.sqlite3` and stores private PDF files under `backend\data\books`. No separate database setup is needed.

## Start the frontend

In a second PowerShell window:

```powershell
cd "C:\Users\Pazhani vel B\OneDrive\Desktop\Infinix\Easy_read\frontend"
npm install
Copy-Item .env.example .env
npm run dev
```

Open `http://localhost:5173`. `VITE_API_URL` may be set in `frontend\.env` when the API runs at a non-default URL.

## Tests and build

```powershell
# Backend tests
cd "C:\Users\Pazhani vel B\OneDrive\Desktop\Infinix\Easy_read\backend"
pip install -r requirements.txt
pytest

# Frontend type-check and production build
cd "C:\Users\Pazhani vel B\OneDrive\Desktop\Infinix\Easy_read\frontend"
npm run build
```

## Features

- Reference-inspired charcoal and amber library, book list, section reader, and right-side tutor panel; responsive desktop/mobile layouts.
- Multiple PDF uploads, 50 MB per-file limit, PDF signature checks, text extraction with original page ranges, and persistent local library.
- Section reading view and browser PDF viewer (search, selection, and zoom controls are provided by the browser's PDF viewer); page navigation and saved progress.
- Local SQLite storage for books, completed sections, reading position, page bookmarks, and saved quiz attempts/accuracy.
- Groq explanations in simple or detailed modes, contextual follow-up questions, source section/page labels, and generated multiple-choice learning checks.
- Browser SpeechSynthesis for reading extracted text and AI responses aloud, with playback speed selection.
- AI requests are grounded in retrieved book text; the tutor is instructed to say when the retrieved content does not answer the question.

## Current limitations

- Scanned/image-only PDFs need OCR; the app detects missing selectable text and explains that processing could not continue.
- Heading detection is heuristic. Books without recognizable headings are grouped into page-led sections.
- Retrieval uses local lexical term matching rather than a vector database or embedding model. This keeps setup lightweight, but paraphrased questions may retrieve less relevant passages.
- The PDF pane uses the browser's built-in PDF viewer. Progress is saved through the page controls; the browser viewer does not report its internal page changes back to the app.
- Speech uses the browser's built-in voice and does not highlight text word-by-word.
- Learning progress stores completed sections and quiz scores, but does not yet provide a session timeline or spaced-repetition scheduler.
- The local app has no user accounts or multi-user access controls; keep its data directory on a trusted machine.
- Groq is required for AI features. Without a configured key, reading, bookmarks, and progress still work; AI actions return a setup message.
