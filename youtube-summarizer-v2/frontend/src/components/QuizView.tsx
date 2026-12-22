import { useState } from "react";
import { api } from "../api";
import type { Quiz } from "../types";

/** Take-the-quiz UI: generate on demand, answer, then reveal correctness. */
export default function QuizView({ videoId, initial }: { videoId: string; initial: Quiz | null }) {
  const [quiz, setQuiz] = useState<Quiz | null>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);

  async function generate() {
    setBusy(true);
    setError("");
    try {
      setQuiz(await api.makeQuiz(videoId, 5));
      setSubmitted(false);
      setAnswers({});
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const score = quiz?.questions.reduce((n, q, i) => n + (answers[i] === q.correct_index ? 1 : 0), 0);
  const answered = Object.keys(answers).length;

  return (
    <section className="card">
      <div className="row between">
        <div>
          <h2>Quiz</h2>
          {!quiz && <p className="muted">Check what you remember with five multiple-choice questions.</p>}
        </div>
        <button onClick={generate} disabled={busy}>
          {busy ? "Generating…" : quiz ? "New quiz" : "Generate quiz"}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {quiz && (
        <>
          {quiz.questions.map((q, qi) => (
            <div key={qi} className="question">
              <h3>{qi + 1}. {q.question}</h3>
              {q.options.map((opt, oi) => {
                const chosen = answers[qi] === oi;
                const correct = submitted && oi === q.correct_index;
                const wrong = submitted && chosen && !correct;
                return (
                  <button
                    key={oi}
                    className={`quiz-option${correct ? " correct" : wrong ? " wrong" : ""}`}
                    aria-pressed={chosen}
                    disabled={submitted}
                    onClick={() => setAnswers({ ...answers, [qi]: oi })}
                  >
                    <span className="letter">{String.fromCharCode(65 + oi)}</span>
                    {opt}
                    {correct && <span className="mark">{chosen ? "Correct" : "Correct answer"}</span>}
                    {wrong && <span className="mark">Your answer</span>}
                  </button>
                );
              })}
              {submitted && q.explanation && <p className="muted" style={{ marginTop: 8 }}>{q.explanation}</p>}
            </div>
          ))}

          <div className="row quiz-foot" role="status">
            {submitted ? (
              <strong>You got {score} of {quiz.questions.length} right.</strong>
            ) : (
              <>
                <button className="primary" disabled={answered < quiz.questions.length} onClick={() => setSubmitted(true)}>
                  Check answers
                </button>
                <span className="muted">{answered} of {quiz.questions.length} answered</span>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
