export type Section = {
  id: string;
  title: string;
  start_page: number;
  end_page: number;
  text: string;
};

export type Book = {
  id: string;
  title: string;
  filename: string;
  total_pages: number;
  current_page: number;
  completed_sections: string[];
  created_at: string;
  section_count: number;
  sections?: Section[];
};

export type Bookmark = {
  id: string;
  book_id: string;
  page: number;
  note: string;
  created_at: string;
};

export type QuizQuestion = {
  question: string;
  options: string[];
  answer: number;
  explanation: string;
};

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8000/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, init);
  } catch {
    throw new Error("Cannot connect to Easy Read API. Start the backend and try again.");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail || `Request failed (${response.status}).`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  listBooks: () => request<Book[]>("/books"),
  getBook: (id: string) => request<Book>(`/books/${id}`),
  uploadBook: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<Book>("/books/upload", { method: "POST", body });
  },
  deleteBook: (id: string) => request<{ deleted: boolean }>(`/books/${id}`, { method: "DELETE" }),
  updateProgress: (id: string, page: number, completedSections: string[]) =>
    request<{ current_page: number; completed_sections: string[] }>(`/progress/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current_page: page, completed_sections: completedSections }),
    }),
  saveQuizResult: (bookId: string, sectionId: string, correctCount: number, totalCount: number) =>
    request<{ book_id: string; correct_count: number; total_count: number }>(`/progress/${bookId}/quiz`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ section_id: sectionId, correct_count: correctCount, total_count: totalCount }),
    }),
  listBookmarks: (id: string) => request<Bookmark[]>(`/bookmarks/${id}`),
  addBookmark: (bookId: string, page: number) =>
    request<Bookmark>("/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: bookId, page }),
    }),
  deleteBookmark: (id: string) => request<{ deleted: boolean }>(`/bookmarks/${id}`, { method: "DELETE" }),
  explain: (bookId: string, sectionId: string, mode: "simple" | "detailed") =>
    request<{ answer: string; section_id: string; pages: string }>("/ai/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: bookId, section_id: sectionId, mode }),
    }),
  ask: (
    bookId: string,
    sectionId: string | undefined,
    question: string,
    history: { role: "user" | "assistant"; content: string }[],
  ) =>
    request<{ answer: string; sources: string }>("/ai/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: bookId, section_id: sectionId, question, history }),
    }),
  quiz: (bookId: string, sectionId: string) =>
    request<{ questions: QuizQuestion[]; pages: string }>("/ai/generate-quiz", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: bookId, section_id: sectionId }),
    }),
};

export function pdfUrl(bookId: string): string {
  return `${API_URL}/books/${bookId}/file`;
}
