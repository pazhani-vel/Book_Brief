from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "BOOKS_DIR", tmp_path / "books")
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "easy_read.sqlite3")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_and_empty_library(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/api/books").json() == []


def test_rejects_non_pdf_and_textless_pdf(client):
    non_pdf = client.post(
        "/api/books/upload",
        files={"file": ("notes.txt", b"not a pdf", "text/plain")},
    )
    assert non_pdf.status_code == 415

    textless = client.post(
        "/api/books/upload",
        files={"file": ("scan.pdf", b"%PDF-this is not a readable PDF", "application/pdf")},
    )
    assert textless.status_code == 422


def test_section_extraction_keeps_page_ranges():
    reader = SimpleNamespace(
        pages=[
            SimpleNamespace(extract_text=lambda: "CHAPTER 1: BASICS\nCore ideas begin here."),
            SimpleNamespace(extract_text=lambda: "More explanation of core ideas."),
            SimpleNamespace(extract_text=lambda: "CHAPTER 2: PRACTICE\nApply the ideas."),
        ]
    )

    sections = main.split_pdf_into_sections(reader)

    assert [(item["title"], item["start_page"], item["end_page"]) for item in sections] == [
        ("CHAPTER 1: BASICS", 1, 2),
        ("CHAPTER 2: PRACTICE", 3, 3),
    ]


def test_retrieval_prefers_relevant_section():
    book = {
        "sections": [
            {"id": "a", "title": "Geometry", "text": "Triangles have three sides."},
            {"id": "b", "title": "Botany", "text": "Plants use sunlight for photosynthesis."},
        ]
    }

    result = main.retrieve_relevant_sections(book, "How does photosynthesis use sunlight?")

    assert [section["id"] for section in result] == ["b"]


def test_upload_progress_bookmarks_and_ai_fallback(client, monkeypatch):
    reader = SimpleNamespace(
        pages=[
            SimpleNamespace(extract_text=lambda: "CHAPTER 1: BASICS\nCore ideas begin here."),
            SimpleNamespace(extract_text=lambda: "More explanation of core ideas."),
        ],
        is_encrypted=False,
    )
    monkeypatch.setattr(main, "PdfReader", lambda *_args, **_kwargs: reader)
    upload = client.post(
        "/api/books/upload",
        files={"file": ("basics.pdf", b"%PDF-1.7 content", "application/pdf")},
    )
    assert upload.status_code == 200
    book = upload.json()
    assert book["title"] == "basics"
    assert book["sections"][0]["start_page"] == 1
    assert book["sections"][0]["end_page"] == 2

    progress = client.post(
        f"/api/progress/{book['id']}",
        json={"current_page": 2, "completed_sections": ["section-1"]},
    )
    assert progress.status_code == 200
    assert client.get(f"/api/progress/{book['id']}").json()["completed_sections"] == ["section-1"]

    quiz_result = client.post(
        f"/api/progress/{book['id']}/quiz",
        json={"section_id": "section-1", "correct_count": 2, "total_count": 3},
    )
    assert quiz_result.status_code == 200
    stats = client.get(f"/api/progress/{book['id']}").json()
    assert stats["quiz_attempts"] == 1
    assert stats["quiz_accuracy_percent"] == 67

    bookmark = client.post("/api/bookmarks", json={"book_id": book["id"], "page": 2})
    assert bookmark.status_code == 200
    assert client.get(f"/api/bookmarks/{book['id']}").json()[0]["page"] == 2

    ai_response = client.post(
        "/api/ai/explain",
        json={"book_id": book["id"], "section_id": "section-1", "mode": "simple"},
    )
    assert ai_response.status_code == 503
    assert "GROQ_API_KEY" in ai_response.json()["detail"]

