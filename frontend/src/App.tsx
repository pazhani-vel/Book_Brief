import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  FileUp,
  Headphones,
  LoaderCircle,
  MessageCircle,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { api, Book, Bookmark as SavedBookmark, pdfUrl, QuizQuestion, Section } from "./api";

type Message = { role: "user" | "assistant"; content: string; sources?: string };

function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [view, setView] = useState<"library" | "reader">("library");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [dragging, setDragging] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [page, setPage] = useState(1);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [bookmarks, setBookmarks] = useState<SavedBookmark[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [quiz, setQuiz] = useState<QuizQuestion[] | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<number, number>>({});
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizResultSaved, setQuizResultSaved] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [speechState, setSpeechState] = useState<"idle" | "speaking" | "paused">("idle");
  const [askEntireBook, setAskEntireBook] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);

  const sections = activeBook?.sections || [];
  const activeSection = sections.find((section) => section.id === activeSectionId) || sections[0] || null;

  const refreshBooks = useCallback(async () => {
    const items = await api.listBooks();
    setBooks(items);
    return items;
  }, []);

  useEffect(() => {
    api.listBooks()
      .then(setBooks)
      .catch((cause: Error) => setError(cause.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, aiLoading]);

  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const openBook = async (book: Book) => {
    setError("");
    try {
      const details = await api.getBook(book.id);
      setActiveBook(details);
      setActiveSectionId(details.sections?.[0]?.id || null);
      setPage(details.current_page);
      setView("reader");
      setShowPdf(false);
      setQuiz(null);
      setMessages([]);
      setBookmarks(await api.listBookmarks(book.id));
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const pdfs = Array.from(files);
    if (!pdfs.length) return;
    setError("");
    setUploading(true);
    try {
      for (const file of pdfs) {
        const uploaded = await api.uploadBook(file);
        const nextBooks = await refreshBooks();
        const saved = nextBooks.find((book) => book.id === uploaded.id) || uploaded;
        await openBook(saved);
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const goToLibrary = () => {
    setView("library");
    setActiveBook(null);
    setError("");
  };

  const removeBook = async (book: Book) => {
    if (!window.confirm(`Remove "${book.title}" and its saved progress?`)) return;
    try {
      await api.deleteBook(book.id);
      setBooks((current) => current.filter((item) => item.id !== book.id));
      if (activeBook?.id === book.id) goToLibrary();
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const savePage = async (nextPage: number) => {
    if (!activeBook) return;
    const boundedPage = Math.max(1, Math.min(activeBook.total_pages, nextPage));
    setPage(boundedPage);
    try {
      await api.updateProgress(activeBook.id, boundedPage, activeBook.completed_sections);
      setBooks((items) => items.map((book) => book.id === activeBook.id ? { ...book, current_page: boundedPage } : book));
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const completeSection = async (section: Section) => {
    if (!activeBook) return;
    const wasCompleted = activeBook.completed_sections.includes(section.id);
    const completed = wasCompleted
      ? activeBook.completed_sections.filter((id) => id !== section.id)
      : [...activeBook.completed_sections, section.id];
    const sectionIndex = sections.findIndex((item) => item.id === section.id);
    const nextSection = autoAdvance && !wasCompleted && sectionIndex >= 0 ? sections[sectionIndex + 1] : undefined;
    const nextPage = nextSection?.start_page || page;
    try {
      await api.updateProgress(activeBook.id, nextPage, completed);
      setActiveBook({ ...activeBook, current_page: nextPage, completed_sections: completed });
      setBooks((items) => items.map((book) => book.id === activeBook.id ? { ...book, current_page: nextPage, completed_sections: completed } : book));
      if (nextSection) {
        setPage(nextPage);
        setActiveSectionId(nextSection.id);
        setMessages([]);
        setQuiz(null);
      }
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const toggleBookmark = async () => {
    if (!activeBook) return;
    const existing = bookmarks.find((bookmark) => bookmark.page === page);
    try {
      if (existing) {
        await api.deleteBookmark(existing.id);
        setBookmarks((items) => items.filter((bookmark) => bookmark.id !== existing.id));
        setToast(`Bookmark removed from page ${page}`);
      } else {
        const saved = await api.addBookmark(activeBook.id, page);
        setBookmarks((items) => [...items, saved].sort((a, b) => a.page - b.page));
        setToast(`Page ${page} bookmarked`);
      }
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const requestExplanation = async (mode: "simple" | "detailed") => {
    if (!activeBook || !activeSection) return;
    setAiLoading(true);
    setError("");
    try {
      const result = await api.explain(activeBook.id, activeSection.id, mode);
      setMessages((items) => [...items, {
        role: "assistant",
        content: result.answer,
        sources: `${activeSection.title} · pages ${result.pages}`,
      }]);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setAiLoading(false);
    }
  };

  const sendQuestion = async (prompt = question) => {
    const trimmed = prompt.trim();
    if (!activeBook || !trimmed || aiLoading) return;
    const history = messages.map(({ role, content }) => ({ role, content }));
    setMessages((items) => [...items, { role: "user", content: trimmed }]);
    setQuestion("");
    setAiLoading(true);
    setError("");
    try {
      const result = await api.ask(activeBook.id, askEntireBook ? undefined : activeSection?.id, trimmed, history);
      setMessages((items) => [...items, { role: "assistant", content: result.answer, sources: result.sources }]);
    } catch (cause) {
      setMessages((items) => items.filter((item, index) => !(index === items.length - 1 && item.role === "user" && item.content === trimmed)));
      setError((cause as Error).message);
    } finally {
      setAiLoading(false);
    }
  };

  const generateQuiz = async () => {
    if (!activeBook || !activeSection) return;
    setQuizLoading(true);
    setError("");
    try {
      const result = await api.quiz(activeBook.id, activeSection.id);
      setQuiz(result.questions);
      setQuizAnswers({});
      setQuizResultSaved(false);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setQuizLoading(false);
    }
  };

  const saveQuizResult = async () => {
    if (!activeBook || !activeSection || !quiz || quizResultSaved) return;
    const correctCount = quiz.reduce((total, item, index) => total + (quizAnswers[index] === item.answer ? 1 : 0), 0);
    try {
      await api.saveQuizResult(activeBook.id, activeSection.id, correctCount, quiz.length);
      setQuizResultSaved(true);
      setToast("Quiz score saved to your learning progress");
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  const readAloud = (text: string) => {
    if (!("speechSynthesis" in window)) {
      setError("Text-to-speech is not available in this browser.");
      return;
    }
    if (speechState === "speaking") {
      window.speechSynthesis.pause();
      setSpeechState("paused");
      return;
    }
    if (speechState === "paused") {
      window.speechSynthesis.resume();
      setSpeechState("speaking");
      return;
    }
    window.speechSynthesis.cancel();
    const speech = new SpeechSynthesisUtterance(text);
    speech.rate = speed;
    speech.onend = () => setSpeechState("idle");
    speech.onerror = () => setSpeechState("idle");
    setSpeechState("speaking");
    window.speechSynthesis.speak(speech);
  };

  const bookProgress = useMemo(() => {
    if (!activeBook) return 0;
    return Math.round((activeBook.completed_sections.length / Math.max(activeBook.section_count, 1)) * 100);
  }, [activeBook]);

  if (loading) {
    return <main className="loading-screen"><LoaderCircle className="spin" /> Preparing your library…</main>;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={goToLibrary} aria-label="Go to your library">
          <span className="brand-mark"><BookOpen size={17} /></span>
          <span>BookBrief</span>
        </button>
        {view === "reader" && activeBook ? (
          <div className="topbar-book-title">{activeBook.title}</div>
        ) : null}
        <button className="topbar-link" onClick={goToLibrary}>Your books ({books.length})</button>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss error"><X size={17} /></button>
        </div>
      )}

      {view === "library" ? (
        <LibraryView
          books={books}
          uploading={uploading}
          dragging={dragging}
          onDragChange={setDragging}
          onFiles={uploadFiles}
          onOpen={openBook}
          onRemove={removeBook}
          onBrowse={() => fileInput.current?.click()}
          fileInput={fileInput}
        />
      ) : activeBook ? (
        <div className="reader-layout">
          <aside className="book-sidebar">
            <div className="sidebar-heading">YOUR BOOKS</div>
            <div className="sidebar-list">
              {books.map((book) => (
                <div className={`sidebar-book ${book.id === activeBook.id ? "selected" : ""}`} key={book.id}>
                  <button className="sidebar-book-open" onClick={() => openBook(book)}>
                    <BookOpen size={17} />
                    <span className="sidebar-book-copy">
                      <strong>{book.title}</strong>
                      <small>{book.section_count} sections · {book.total_pages} pages</small>
                    </span>
                  </button>
                  <button className="icon-button sidebar-remove" onClick={() => removeBook(book)} aria-label={`Remove ${book.title}`}>
                    <X size={15} />
                  </button>
                </div>
              ))}
            </div>
            <button className="sidebar-add" onClick={() => fileInput.current?.click()}><Plus size={17} /> Add a book</button>
            <input ref={fileInput} className="visually-hidden" type="file" accept=".pdf,application/pdf" multiple onChange={(event) => event.target.files && uploadFiles(event.target.files)} />
            <div className="sidebar-progress">
              <span>LEARNING PROGRESS</span>
              <div className="progress-line"><i style={{ width: `${bookProgress}%` }} /></div>
              <small>{bookProgress}% of sections completed</small>
            </div>
          </aside>

          <main className="reader-main">
            <div className="reader-heading">
              <button className="back-button" onClick={goToLibrary}><ArrowLeft size={17} /> Library</button>
              <div className="reader-title-row">
                <div>
                  <h1>{activeBook.title}</h1>
                  <p>{activeBook.section_count} sections · {activeBook.total_pages} pages</p>
                </div>
                <div className="reader-actions">
                  <label className="keep-reading"><input type="checkbox" checked={autoAdvance} onChange={(event) => setAutoAdvance(event.target.checked)} /> <span>Keep reading the next section</span></label>
                  <button className={`view-toggle ${showPdf ? "active" : ""}`} onClick={() => setShowPdf(!showPdf)}>
                    <BookOpen size={15} /> {showPdf ? "Sections" : "Read PDF"}
                  </button>
                </div>
              </div>
            </div>
            {showPdf ? (
              <div className="pdf-reader">
                <div className="pdf-toolbar">
                  <button className="icon-button" disabled={page <= 1} onClick={() => savePage(page - 1)} aria-label="Previous page"><ArrowLeft size={16} /></button>
                  <span>Page</span>
                  <input aria-label="Current page" type="number" min={1} max={activeBook.total_pages} value={page} onChange={(event) => savePage(Number(event.target.value) || 1)} />
                  <span>of {activeBook.total_pages}</span>
                  <button className="icon-button" disabled={page >= activeBook.total_pages} onClick={() => savePage(page + 1)} aria-label="Next page"><ArrowRight size={16} /></button>
                  <button className={`icon-button ${bookmarks.some((mark) => mark.page === page) ? "bookmark-active" : ""}`} onClick={toggleBookmark} aria-label="Toggle bookmark"><Bookmark size={16} /></button>
                  <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} aria-label="Speech speed">
                    <option value={0.75}>0.75×</option><option value={1}>1×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
                  </select>
                </div>
                <iframe title={`PDF reader for ${activeBook.title}`} src={`${pdfUrl(activeBook.id)}#page=${page}`} />
              </div>
            ) : (
              <div className="section-list">
                {sections.map((section, index) => (
                  <SectionCard
                    key={section.id}
                    section={section}
                    index={index}
                    selected={section.id === activeSection?.id}
                    completed={activeBook.completed_sections.includes(section.id)}
                    onSelect={() => { setActiveSectionId(section.id); setMessages([]); setQuiz(null); }}
                    onComplete={() => completeSection(section)}
                    onRead={() => readAloud(section.text)}
                    onTeach={() => { setActiveSectionId(section.id); void requestExplanation("simple"); }}
                  />
                ))}
                {!sections.length && <div className="empty-sections">No readable sections were found in this PDF.</div>}
              </div>
            )}
          </main>

          <TutorPanel
            section={activeSection}
            messages={messages}
            question={question}
            loading={aiLoading}
            bookmarks={bookmarks}
            askEntireBook={askEntireBook}
            onAskEntireBookChange={setAskEntireBook}
            speechState={speechState}
            speed={speed}
            onSpeedChange={setSpeed}
            onQuestionChange={setQuestion}
            onSend={() => void sendQuestion()}
            onPrompt={(prompt) => void sendQuestion(prompt)}
            onExplain={requestExplanation}
            onQuiz={() => void generateQuiz()}
            onRead={(text) => readAloud(text)}
            messagesEnd={messagesEnd}
          />
        </div>
      ) : null}

      {quiz && activeSection && (
        <QuizDialog
          section={activeSection}
          questions={quiz}
          answers={quizAnswers}
          saved={quizResultSaved}
          onAnswer={(questionIndex, optionIndex) => setQuizAnswers((current) => ({ ...current, [questionIndex]: optionIndex }))}
          onSave={saveQuizResult}
          onClose={() => setQuiz(null)}
        />
      )}
      {quizLoading && <div className="floating-loading"><LoaderCircle className="spin" /> Creating your learning check…</div>}
      {toast && <div className="toast"><CheckCircle2 size={17} /> {toast}</div>}
    </div>
  );
}

type LibraryProps = {
  books: Book[];
  uploading: boolean;
  dragging: boolean;
  onDragChange: (dragging: boolean) => void;
  onFiles: (files: FileList | File[]) => void;
  onOpen: (book: Book) => void;
  onRemove: (book: Book) => void;
  onBrowse: () => void;
  fileInput: React.RefObject<HTMLInputElement>;
};

function LibraryView(props: LibraryProps) {
  const { books, uploading, dragging, onDragChange, onFiles, onOpen, onRemove, onBrowse, fileInput } = props;
  return (
    <main className="library-page">
      {books.length === 0 ? (
        <section
          className="welcome"
          onDragOver={(event) => { event.preventDefault(); onDragChange(true); }}
          onDragLeave={() => onDragChange(false)}
          onDrop={(event) => { event.preventDefault(); onDragChange(false); onFiles(event.dataTransfer.files); }}
        >
          <div className="eyebrow"><Sparkles size={14} /> YOUR PERSONAL BOOK TEACHER</div>
          <h1>Give it a book.<br />Hear what matters.</h1>
          <p>Your book is split into sections, each boiled down to its important points,<br className="desktop-break" /> read aloud, with a chat for anything you want to ask.</p>
          <div className={`upload-card ${dragging ? "dragging" : ""}`}>
            <span className="upload-icon"><FileUp size={23} /></span>
            <h2>{uploading ? "Reading your book…" : dragging ? "Drop your book here" : "Drag your book here"}</h2>
            <p>PDF files only. You can add several.</p>
            <button className="primary-button browse-button" disabled={uploading} onClick={onBrowse}>
              {uploading ? <><LoaderCircle size={17} className="spin" /> Processing PDF</> : "Browse your computer"}
            </button>
            <input ref={fileInput} className="visually-hidden" type="file" accept=".pdf,application/pdf" multiple onChange={(event) => event.target.files && onFiles(event.target.files)} />
            <span className="upload-limit">Up to 50 MB per book</span>
          </div>
        </section>
      ) : (
        <section className="library-content">
          <div className="library-intro">
            <div>
              <div className="eyebrow"><Sparkles size={14} /> YOUR PERSONAL BOOK TEACHER</div>
              <h1>Your reading desk.</h1>
              <p>Pick up where you left off, or give your next book a try.</p>
            </div>
            <button className="primary-button" disabled={uploading} onClick={onBrowse}>
              {uploading ? <LoaderCircle size={17} className="spin" /> : <Plus size={17} />} Add a book
            </button>
          </div>
          <div
            className={`drop-strip ${dragging ? "dragging" : ""}`}
            onDragOver={(event) => { event.preventDefault(); onDragChange(true); }}
            onDragLeave={() => onDragChange(false)}
            onDrop={(event) => { event.preventDefault(); onDragChange(false); onFiles(event.dataTransfer.files); }}
          >
            <FileUp size={17} /> {uploading ? "Reading your PDF…" : "Drop another PDF here, or "}
            {!uploading && <button onClick={onBrowse}>browse your computer</button>}
          </div>
          <div className="book-grid">
            {books.map((book) => {
              const progress = Math.round((book.completed_sections.length / Math.max(book.section_count, 1)) * 100);
              return (
                <article className="book-card" key={book.id}>
                  <button className="book-card-open" onClick={() => onOpen(book)}>
                    <div className="book-cover"><BookOpen size={28} /><span>{book.total_pages} PAGES</span></div>
                    <div className="book-card-copy">
                      <h2>{book.title}</h2>
                      <p>{book.section_count} sections · {book.total_pages} pages</p>
                      <div className="card-progress"><i style={{ width: `${progress}%` }} /></div>
                      <small>{progress ? `${progress}% learned` : `Continue at page ${book.current_page}`}</small>
                    </div>
                  </button>
                  <button className="icon-button card-delete" onClick={() => onRemove(book)} aria-label={`Remove ${book.title}`}><Trash2 size={16} /></button>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}

type SectionCardProps = {
  section: Section;
  index: number;
  selected: boolean;
  completed: boolean;
  onSelect: () => void;
  onComplete: () => void;
  onRead: () => void;
  onTeach: () => void;
};

function SectionCard({ section, index, selected, completed, onSelect, onComplete, onRead, onTeach }: SectionCardProps) {
  return (
    <article className={`section-card ${selected ? "expanded" : ""}`}>
      <div className="section-card-heading">
        <button className="section-toggle" onClick={onSelect} aria-expanded={selected}>
          <span className="section-number">{String(index + 1).padStart(2, "0")}</span>
          <span className="section-title-block">
            <strong>{section.title}</strong>
            <small>Pages {section.start_page}{section.end_page !== section.start_page ? `–${section.end_page}` : ""}</small>
          </span>
          <ChevronDown className="section-chevron" size={16} />
        </button>
        <button
          className={`complete-mark ${completed ? "done" : ""}`}
          onClick={onComplete}
          aria-label={completed ? "Mark section incomplete" : "Mark section complete"}
          aria-pressed={completed}
        >
          {completed ? <CheckCircle2 size={19} /> : <Check size={18} />}
        </button>
      </div>
      {selected && (
        <div className="section-card-content">
          <p>{section.text.slice(0, 420)}{section.text.length > 420 ? "…" : ""}</p>
          <div className="section-buttons">
            <button className="primary-button small-button" onClick={onRead}><Volume2 size={16} /> Read aloud</button>
            <button className="outline-button small-button" onClick={onTeach}><Sparkles size={15} /> Teach me</button>
          </div>
        </div>
      )}
    </article>
  );
}

type TutorProps = {
  section: Section | null;
  messages: Message[];
  question: string;
  loading: boolean;
  bookmarks: SavedBookmark[];
  askEntireBook: boolean;
  onAskEntireBookChange: (value: boolean) => void;
  speechState: "idle" | "speaking" | "paused";
  speed: number;
  onSpeedChange: (value: number) => void;
  onQuestionChange: (value: string) => void;
  onSend: () => void;
  onPrompt: (prompt: string) => void;
  onExplain: (mode: "simple" | "detailed") => void;
  onQuiz: () => void;
  onRead: (text: string) => void;
  messagesEnd: React.RefObject<HTMLDivElement>;
};

function TutorPanel(props: TutorProps) {
  const {
    section, messages, question, loading, bookmarks, askEntireBook, onAskEntireBookChange,
    speechState, speed, onSpeedChange, onQuestionChange, onSend, onPrompt, onExplain,
    onQuiz, onRead, messagesEnd,
  } = props;
  const prompts = ["Explain this section simply", "What is the main point here?", "Which terms should I remember?"];
  return (
    <aside className="tutor-panel">
      <div className="tutor-header">
        <span className="sidebar-heading">ASK ABOUT THIS SECTION</span>
        <h2>{section?.title || "Choose a section"}</h2>
        {section && <p>Pages {section.start_page}–{section.end_page}</p>}
      </div>
      <div className="tutor-conversation">
        {!messages.length ? (
          <>
            <div className="tutor-intro">
              <p>Stuck on something in this section? Ask, and the answer comes from the section itself.</p>
              <div className="suggestions">
                {prompts.map((prompt) => (
                  <button key={prompt} onClick={() => prompt.startsWith("Explain") ? onExplain("simple") : onPrompt(prompt)} disabled={!section || loading}>{prompt}</button>
                ))}
              </div>
              {section && (
                <>
                <div className="tutor-tools">
                  <button onClick={() => onExplain("detailed")} disabled={loading}><Sparkles size={14} /> Detailed lesson</button>
                  <button onClick={onQuiz} disabled={loading}><MessageCircle size={14} /> Learning check</button>
                </div>
                <div className="voice-controls">
                  <button onClick={() => onRead(messages.slice().reverse().find((message) => message.role === "assistant")?.content || section.text)}>
                    {speechState === "speaking" ? "Pause audio" : speechState === "paused" ? "Resume audio" : <><Headphones size={14} /> Listen to section</>}
                  </button>
                  <select value={speed} onChange={(event) => onSpeedChange(Number(event.target.value))} aria-label="Speech speed">
                    <option value={0.75}>0.75×</option><option value={1}>1×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
                  </select>
                </div>
                </>
              )}
              {bookmarks.length > 0 && (
                <div className="saved-pages">
                  <strong><Bookmark size={14} /> Bookmarks</strong>
                  {bookmarks.map((mark) => <span key={mark.id}>Page {mark.page}</span>)}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="message-list">
            {messages.map((message, index) => (
              <div className={`chat-message ${message.role}`} key={`${index}-${message.content.slice(0, 16)}`}>
                <span className="message-avatar">{message.role === "assistant" ? <Sparkles size={14} /> : "You"}</span>
                <div className="message-content">
                  <p>{message.content}</p>
                  {message.sources && <small>From {message.sources}</small>}
                  {message.role === "assistant" && (
                    <button className="read-answer" onClick={() => onRead(message.content)}><Headphones size={14} /> Listen</button>
                  )}
                </div>
              </div>
            ))}
            {loading && <div className="assistant-typing"><LoaderCircle className="spin" size={17} /> Finding an answer in your book…</div>}
            <div ref={messagesEnd} />
          </div>
        )}
      </div>
      <form className="ask-form" onSubmit={(event) => { event.preventDefault(); onSend(); }}>
        <input value={question} onChange={(event) => onQuestionChange(event.target.value)} placeholder={askEntireBook ? "Ask a question about this book" : "Ask a question about this section"} disabled={!section || loading} aria-label="Ask the AI tutor" />
        <button type="submit" disabled={!section || !question.trim() || loading} aria-label="Send question">{loading ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}</button>
      </form>
      <label className="book-scope-toggle"><input type="checkbox" checked={askEntireBook} onChange={(event) => onAskEntireBookChange(event.target.checked)} /> Ask across the whole book</label>
    </aside>
  );
}

type QuizDialogProps = {
  section: Section;
  questions: QuizQuestion[];
  answers: Record<number, number>;
  saved: boolean;
  onAnswer: (questionIndex: number, optionIndex: number) => void;
  onSave: () => void;
  onClose: () => void;
};

function QuizDialog({ section, questions, answers, saved, onAnswer, onSave, onClose }: QuizDialogProps) {
  const score = questions.reduce((total, item, index) => total + (answers[index] === item.answer ? 1 : 0), 0);
  const completed = Object.keys(answers).length === questions.length;
  return (
    <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="quiz-dialog" role="dialog" aria-modal="true" aria-labelledby="quiz-title">
        <div className="quiz-heading">
          <div><span className="eyebrow"><Sparkles size={14} /> LEARNING CHECK</span><h2 id="quiz-title">{section.title}</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close learning check"><X size={19} /></button>
        </div>
        <div className="quiz-body">
          {questions.map((item, index) => (
            <div className="quiz-question" key={item.question}>
              <h3>{index + 1}. {item.question}</h3>
              <div className="quiz-options">
                {item.options.map((option, optionIndex) => {
                  const answered = answers[index] !== undefined;
                  const correct = optionIndex === item.answer;
                  const chosen = answers[index] === optionIndex;
                  return (
                    <button
                      key={option}
                      disabled={answered}
                      className={`${chosen ? "chosen" : ""} ${answered && correct ? "correct" : ""} ${chosen && !correct ? "incorrect" : ""}`}
                      onClick={() => onAnswer(index, optionIndex)}
                    >
                      <span>{String.fromCharCode(65 + optionIndex)}</span>{option}
                    </button>
                  );
                })}
              </div>
              {answers[index] !== undefined && <p className="quiz-explanation">{item.explanation}</p>}
            </div>
          ))}
          {completed && <div className="quiz-score"><CheckCircle2 size={19} /> You got {score} of {questions.length} correct{saved ? " · saved" : ""}</div>}
        </div>
        <div className="quiz-footer">
          <span>Questions from pages {section.start_page}–{section.end_page}</span>
          <div className="quiz-footer-actions">
            {completed && <button className="outline-button" onClick={onSave} disabled={saved}>{saved ? "Saved" : "Save result"}</button>}
            <button className="outline-button" onClick={onClose}>Done</button>
          </div>
        </div>
      </section>
    </div>
  );
}

export default App;
