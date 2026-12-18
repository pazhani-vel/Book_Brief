from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from pypdf import PdfReader


load_dotenv(Path(__file__).parent / ".env")
DATA_DIR = Path(os.getenv("EASY_READ_DATA_DIR", Path(__file__).parent / "data")).resolve()
BOOKS_DIR = DATA_DIR / "books"
DB_PATH = DATA_DIR / "easy_read.sqlite3"
MAX_UPLOAD_BYTES = int(os.getenv("EASY_READ_MAX_UPLOAD_MB", "50")) * 1024 * 1024
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
STOP_WORDS = set(
    "a about after again all also am an and any are as at be because been before being between "
    "both but by can could did do does doing down during each few for from further had has have "
    "having he her here hers herself him himself his how i if in into is it its itself just me "
    "more most my myself no nor not of off on once only or other our ours ourselves out over own "
    "same she should so some such than that the their theirs them themselves then there these they "
    "this those through to too under until up very was we were what when where which while who whom "
    "why will with would you your yours yourself yourselves".split()
)


def connect_db() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BOOKS_DIR.mkdir(parents=True, exist_ok=True)
    with connect_db() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                filename TEXT NOT NULL,
                total_pages INTEGER NOT NULL,
                current_page INTEGER NOT NULL DEFAULT 1,
                completed_sections TEXT NOT NULL DEFAULT '[]',
                sections TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bookmarks (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                page INTEGER NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(book_id, page)
            );
            CREATE TABLE IF NOT EXISTS quiz_results (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                section_id TEXT NOT NULL,
                correct_count INTEGER NOT NULL,
                total_count INTEGER NOT NULL,
                completed_at TEXT NOT NULL
            );
            """
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_db()
    yield


app = FastAPI(title="Easy Read API", version="1.0.0", lifespan=lifespan)
origins = [
    origin.strip()
    for origin in os.getenv("EASY_READ_CORS_ORIGINS", "http://localhost:5173").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type"],
)


class ProgressUpdate(BaseModel):
    current_page: int = Field(ge=1)
    completed_sections: list[str] | None = None


class BookmarkCreate(BaseModel):
    book_id: str
    page: int = Field(ge=1)
    note: str = Field(default="", max_length=500)


class ExplainRequest(BaseModel):
    book_id: str
    section_id: str
    mode: str = Field(default="simple", pattern="^(simple|detailed)$")


class AskRequest(BaseModel):
    book_id: str
    question: str = Field(min_length=1, max_length=2000)
    section_id: str | None = None
    history: list[dict[str, str]] = Field(default_factory=list, max_length=12)


class QuizRequest(BaseModel):
    book_id: str
    section_id: str


class QuizResultCreate(BaseModel):
    section_id: str
    correct_count: int = Field(ge=0)
    total_count: int = Field(gt=0)


def get_book(book_id: str) -> dict[str, Any]:
    with connect_db() as connection:
        row = connection.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    book = dict(row)
    book["sections"] = json.loads(book["sections"])
    book["completed_sections"] = json.loads(book["completed_sections"])
    return book


def public_book(book: dict[str, Any], include_sections: bool = False) -> dict[str, Any]:
    result = {
        "id": book["id"],
        "title": book["title"],
        "filename": book["filename"],
        "total_pages": book["total_pages"],
        "current_page": book["current_page"],
        "completed_sections": book["completed_sections"],
        "created_at": book["created_at"],
        "section_count": len(book["sections"]),
    }
    if include_sections:
        result["sections"] = book["sections"]
    return result


def split_pdf_into_sections(reader: PdfReader) -> list[dict[str, Any]]:
    heading_pattern = re.compile(
        r"^(?:(?:chapter|section|part)\s+[\w.-]+[\s:.-]*.{0,100}|"
        r"\d+(?:\.\d+)*[\s.)-]+.{2,100})$",
        re.IGNORECASE,
    )
    sections: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None

    for page_number, page in enumerate(reader.pages, start=1):
        text = re.sub(r"[ \t]+\n", "\n", page.extract_text() or "")
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        if not text:
            continue
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        heading = None
        if lines:
            candidate = lines[0].strip(" -")
            if len(candidate) <= 120 and (
                heading_pattern.match(candidate)
                or (len(candidate.split()) <= 10 and candidate.isupper() and len(candidate) > 3)
            ):
                heading = candidate

        if current is None or heading:
            if current is not None:
                sections.append(current)
            section_title = heading or ("Introduction" if not sections else f"Page {page_number}")
            current = {
                "id": f"section-{len(sections) + 1}",
                "title": section_title,
                "start_page": page_number,
                "end_page": page_number,
                "text": text,
            }
        else:
            current["end_page"] = page_number
            current["text"] += f"\n\n{text}"

    if current is not None:
        sections.append(current)
    return sections


def retrieve_relevant_sections(book: dict[str, Any], query: str, limit: int = 4) -> list[dict[str, Any]]:
    terms = {term for term in re.findall(r"[a-z0-9]{2,}", query.lower()) if term not in STOP_WORDS}
    ranked: list[tuple[int, dict[str, Any]]] = []
    for section in book["sections"]:
        section_terms = re.findall(r"[a-z0-9]{2,}", f"{section['title']} {section['text']}".lower())
        counts: dict[str, int] = {}
        for term in section_terms:
            counts[term] = counts.get(term, 0) + 1
        score = sum(min(counts.get(term, 0), 3) for term in terms)
        if score:
            ranked.append((score, section))
    ranked.sort(key=lambda result: result[0], reverse=True)
    if not ranked:
        return book["sections"][:1]
    return [section for _, section in ranked[:limit]]


async def call_groq(messages: list[dict[str, str]], json_mode: bool = False) -> str:
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="AI teaching is not configured yet. Add GROQ_API_KEY to backend/.env and restart the API.",
        )
    payload: dict[str, Any] = {
        "model": GROQ_MODEL,
        "messages": messages,
        "temperature": 0.3,
        "max_tokens": 1800,
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                GROQ_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
        response.raise_for_status()
    except httpx.TimeoutException as error:
        raise HTTPException(status_code=504, detail="Groq took too long to respond. Please try again.") from error
    except httpx.HTTPStatusError as error:
        raise HTTPException(
            status_code=502,
            detail=f"Groq request failed ({error.response.status_code}). Check your API key and configured model.",
        ) from error
    except httpx.RequestError as error:
        raise HTTPException(status_code=502, detail="Could not connect to Groq. Check your network connection.") from error
    data = response.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as error:
        raise HTTPException(status_code=502, detail="Groq returned an unexpected response.") from error


def grounded_prompt(book: dict[str, Any], sections: list[dict[str, Any]]) -> str:
    excerpts = "\n\n".join(
        f"[{section['title']}, pages {section['start_page']}-{section['end_page']}]\n"
        f"{section['text'][:9000]}"
        for section in sections
    )
    return (
        f"You are a patient teacher helping someone understand the uploaded book "
        f"{book['title']!r}. Ground claims in these retrieved book excerpts only. "
        "If the excerpts do not contain the answer, say so plainly. Do not invent book content. "
        "Label any outside analogy as an example, not as the author's claim. Include page references "
        "using the supplied page ranges when possible.\n\nBOOK EXCERPTS:\n"
        f"{excerpts}"
    )


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/books/upload")
async def upload_book(file: UploadFile = File(...)) -> dict[str, Any]:
    if not file.filename or Path(file.filename).suffix.lower() != ".pdf":
        raise HTTPException(status_code=415, detail="Choose a PDF file.")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"PDF exceeds the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit.")
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=415, detail="This file does not appear to be a valid PDF.")
    try:
        import io

        reader = PdfReader(io.BytesIO(content), strict=False)
        if reader.is_encrypted:
            raise HTTPException(status_code=422, detail="This PDF is password-protected. Remove its password and try again.")
        sections = split_pdf_into_sections(reader)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=422, detail="The PDF could not be read. It may be damaged or password-protected.") from error
    if not sections:
        raise HTTPException(
            status_code=422,
            detail="No selectable text was found. This may be a scanned PDF; OCR support is not configured yet.",
        )

    book_id = str(uuid.uuid4())
    filename = f"{book_id}.pdf"
    title = Path(file.filename).stem.strip()[:160] or "Untitled book"
    book = {
        "id": book_id,
        "title": title,
        "filename": filename,
        "total_pages": len(reader.pages),
        "current_page": 1,
        "completed_sections": [],
        "sections": sections,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    target = BOOKS_DIR / filename
    target.write_bytes(content)
    try:
        with connect_db() as connection:
            connection.execute(
                """INSERT INTO books
                (id, title, filename, total_pages, current_page, completed_sections, sections, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    book["id"],
                    book["title"],
                    book["filename"],
                    book["total_pages"],
                    1,
                    json.dumps([]),
                    json.dumps(sections),
                    book["created_at"],
                ),
            )
    except Exception:
        target.unlink(missing_ok=True)
        raise
    return public_book(book, include_sections=True)


@app.get("/api/books")
def list_books() -> list[dict[str, Any]]:
    with connect_db() as connection:
        rows = connection.execute("SELECT * FROM books ORDER BY created_at DESC").fetchall()
    return [public_book({**dict(row), "sections": json.loads(row["sections"]), "completed_sections": json.loads(row["completed_sections"])}) for row in rows]


@app.get("/api/books/{book_id}")
def book_details(book_id: str) -> dict[str, Any]:
    return public_book(get_book(book_id), include_sections=True)


@app.get("/api/books/{book_id}/file")
def book_file(book_id: str):
    from fastapi.responses import FileResponse

    book = get_book(book_id)
    path = BOOKS_DIR / book["filename"]
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The stored PDF is missing.")
    return FileResponse(path, media_type="application/pdf", filename=book["filename"])


@app.delete("/api/books/{book_id}")
def delete_book(book_id: str) -> dict[str, bool]:
    book = get_book(book_id)
    with connect_db() as connection:
        connection.execute("DELETE FROM books WHERE id = ?", (book_id,))
    (BOOKS_DIR / book["filename"]).unlink(missing_ok=True)
    return {"deleted": True}


@app.get("/api/books/{book_id}/chapters")
def book_chapters(book_id: str) -> list[dict[str, Any]]:
    return get_book(book_id)["sections"]


@app.get("/api/progress/{book_id}")
def get_progress(book_id: str) -> dict[str, Any]:
    book = get_book(book_id)
    with connect_db() as connection:
        quiz_stats = connection.execute(
            """SELECT COUNT(*) AS attempts, COALESCE(SUM(correct_count), 0) AS correct,
            COALESCE(SUM(total_count), 0) AS total FROM quiz_results WHERE book_id = ?""",
            (book_id,),
        ).fetchone()
    accuracy = round(100 * quiz_stats["correct"] / quiz_stats["total"]) if quiz_stats["total"] else 0
    return {
        "book_id": book_id,
        "current_page": book["current_page"],
        "total_pages": book["total_pages"],
        "completed_sections": book["completed_sections"],
        "quiz_attempts": quiz_stats["attempts"],
        "quiz_accuracy_percent": accuracy,
    }


@app.post("/api/progress/{book_id}")
def update_progress(book_id: str, update: ProgressUpdate) -> dict[str, Any]:
    book = get_book(book_id)
    page = min(update.current_page, book["total_pages"])
    completed = update.completed_sections if update.completed_sections is not None else book["completed_sections"]
    valid_ids = {section["id"] for section in book["sections"]}
    if any(section_id not in valid_ids for section_id in completed):
        raise HTTPException(status_code=422, detail="Progress contains an unknown section.")
    with connect_db() as connection:
        connection.execute(
            "UPDATE books SET current_page = ?, completed_sections = ? WHERE id = ?",
            (page, json.dumps(completed), book_id),
        )
    return {"book_id": book_id, "current_page": page, "completed_sections": completed}


@app.post("/api/progress/{book_id}/quiz")
def save_quiz_result(book_id: str, result: QuizResultCreate) -> dict[str, Any]:
    book = get_book(book_id)
    if result.section_id not in {section["id"] for section in book["sections"]}:
        raise HTTPException(status_code=422, detail="Quiz result contains an unknown section.")
    if result.correct_count > result.total_count:
        raise HTTPException(status_code=422, detail="Correct answers cannot exceed the number of questions.")
    with connect_db() as connection:
        connection.execute(
            """INSERT INTO quiz_results
            (id, book_id, section_id, correct_count, total_count, completed_at)
            VALUES (?, ?, ?, ?, ?, ?)""",
            (
                str(uuid.uuid4()),
                book_id,
                result.section_id,
                result.correct_count,
                result.total_count,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    return {
        "book_id": book_id,
        "section_id": result.section_id,
        "correct_count": result.correct_count,
        "total_count": result.total_count,
    }


@app.post("/api/bookmarks")
def create_bookmark(bookmark: BookmarkCreate) -> dict[str, Any]:
    book = get_book(bookmark.book_id)
    if bookmark.page > book["total_pages"]:
        raise HTTPException(status_code=422, detail="Bookmark page is beyond the end of this book.")
    bookmark_id = str(uuid.uuid4())
    with connect_db() as connection:
        connection.execute(
            """INSERT INTO bookmarks (id, book_id, page, note, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(book_id, page) DO UPDATE SET note = excluded.note""",
            (bookmark_id, bookmark.book_id, bookmark.page, bookmark.note, datetime.now(timezone.utc).isoformat()),
        )
        row = connection.execute(
            "SELECT id, book_id, page, note, created_at FROM bookmarks WHERE book_id = ? AND page = ?",
            (bookmark.book_id, bookmark.page),
        ).fetchone()
    return dict(row)


@app.get("/api/bookmarks/{book_id}")
def list_bookmarks(book_id: str) -> list[dict[str, Any]]:
    get_book(book_id)
    with connect_db() as connection:
        rows = connection.execute(
            "SELECT id, book_id, page, note, created_at FROM bookmarks WHERE book_id = ? ORDER BY page",
            (book_id,),
        ).fetchall()
    return [dict(row) for row in rows]


@app.delete("/api/bookmarks/{bookmark_id}")
def delete_bookmark(bookmark_id: str) -> dict[str, bool]:
    with connect_db() as connection:
        cursor = connection.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Bookmark not found.")
    return {"deleted": True}


@app.post("/api/ai/explain")
async def explain_section(request: ExplainRequest) -> dict[str, str]:
    book = get_book(request.book_id)
    section = next((item for item in book["sections"] if item["id"] == request.section_id), None)
    if section is None:
        raise HTTPException(status_code=404, detail="Section not found.")
    style = "a clear, beginner-friendly explanation with a practical analogy" if request.mode == "simple" else "a thorough, structured explanation of the ideas and how they relate"
    answer = await call_groq(
        [
            {"role": "system", "content": grounded_prompt(book, [section])},
            {
                "role": "user",
                "content": f"Teach me the section {section['title']!r} in {style}. "
                "Include a clear explanation, a practical example labeled as an example, difficult terms, "
                "key takeaways, and connections to earlier ideas only when the excerpts support them. "
                "Finish with one question that helps me check my understanding. Cite the section's page range.",
            },
        ]
    )
    return {"answer": answer, "section_id": section["id"], "pages": f"{section['start_page']}-{section['end_page']}"}


@app.post("/api/ai/ask")
async def ask_tutor(request: AskRequest) -> dict[str, str]:
    book = get_book(request.book_id)
    history = [
        {"role": item["role"], "content": item["content"][:2000]}
        for item in request.history[-8:]
        if item.get("role") in {"user", "assistant"} and isinstance(item.get("content"), str)
    ]
    target_sections = (
        [section for section in book["sections"] if section["id"] == request.section_id]
        if request.section_id
        else retrieve_relevant_sections(
            book,
            " ".join([item["content"] for item in history if item["role"] == "user"] + [request.question]),
        )
    )
    if request.section_id and not target_sections:
        raise HTTPException(status_code=404, detail="Section not found.")
    answer = await call_groq(
        [
            {"role": "system", "content": grounded_prompt(book, target_sections)},
            *history,
            {"role": "user", "content": request.question},
        ]
    )
    sources = ", ".join(
        f"{section['title']} (p. {section['start_page']}-{section['end_page']})"
        for section in target_sections
    )
    return {"answer": answer, "sources": sources}


@app.post("/api/ai/simplify")
async def simplify_section(request: ExplainRequest) -> dict[str, str]:
    request.mode = "simple"
    return await explain_section(request)


@app.post("/api/ai/generate-quiz")
async def generate_quiz(request: QuizRequest) -> dict[str, Any]:
    book = get_book(request.book_id)
    section = next((item for item in book["sections"] if item["id"] == request.section_id), None)
    if section is None:
        raise HTTPException(status_code=404, detail="Section not found.")
    content = await call_groq(
        [
            {"role": "system", "content": grounded_prompt(book, [section])},
            {
                "role": "user",
                "content": "Create three multiple-choice learning-check questions using only the section. "
                "Return JSON as {\"questions\":[{\"question\":\"...\",\"options\":[\"...\",\"...\",\"...\",\"...\"],"
                "\"answer\":0,\"explanation\":\"...\"}]}. The answer is the zero-based correct option index.",
            },
        ],
        json_mode=True,
    )
    try:
        payload = json.loads(content)
        questions = payload["questions"]
        if not isinstance(questions, list) or not questions:
            raise ValueError("No questions")
        for item in questions:
            if (
                not isinstance(item.get("question"), str)
                or not isinstance(item.get("options"), list)
                or len(item["options"]) != 4
                or item.get("answer") not in range(4)
                or not isinstance(item.get("explanation"), str)
            ):
                raise ValueError("Invalid question shape")
    except (ValueError, KeyError, TypeError) as error:
        raise HTTPException(status_code=502, detail="The AI returned a quiz in an unexpected format. Please try again.") from error
    return {"questions": questions, "pages": f"{section['start_page']}-{section['end_page']}"}
