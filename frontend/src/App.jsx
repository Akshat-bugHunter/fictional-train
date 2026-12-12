import { useState, useEffect } from "react";

export default function App() {
  const [pollId, setPollId] = useState(window.location.hash.replace("#", ""));
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [pollData, setPollData] = useState(null);
  const [error, setError] = useState("");

  const fetchPoll = async (id) => {
    try {
      const res = await fetch(`/api/polls/${id}`);
      if (res.ok) {
        setPollData(await res.json());
        setError("");
      } else {
        setError("Poll not found.");
      }
    } catch {
      setError("Unable to reach server.");
    }
  };

  useEffect(() => {
    if (!pollId) return;
    fetchPoll(pollId);
    const interval = setInterval(() => fetchPoll(pollId), 2000);
    return () => clearInterval(interval);
  }, [pollId]);

  const createPoll = async (e) => {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/polls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, options }),
    });
    const data = await res.json();
    if (res.ok && data.poll_id) {
      window.location.hash = data.poll_id;
      setPollId(data.poll_id);
    } else {
      setError(data.error || "Failed to create poll.");
    }
  };

  const castVote = async (optionId) => {
    await fetch(`/api/polls/${pollId}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ option_id: optionId }),
    });
    fetchPoll(pollId);
  };

  const totalVotes = pollData?.options.reduce((sum, o) => sum + o.votes, 0) || 0;

  return (
    <div style={{ maxWidth: 480, margin: "3rem auto", fontFamily: "system-ui, sans-serif", padding: "0 1rem" }}>
      <h2>QuickPoll (Node + Postgres + Redis)</h2>
      {error && <p style={{ color: "crimson" }}>{error}</p>}

      {!pollId ? (
        <form onSubmit={createPoll} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <input
            placeholder="Ask a question..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            style={{ padding: 8 }}
            required
          />
          {options.map((opt, i) => (
            <input
              key={i}
              placeholder={`Option ${i + 1}`}
              value={opt}
              onChange={(e) => {
                const copy = [...options];
                copy[i] = e.target.value;
                setOptions(copy);
              }}
              style={{ padding: 8 }}
              required={i < 2}
            />
          ))}
          <button type="button" onClick={() => setOptions([...options, ""])} style={{ padding: 8 }}>
            + Add Option
          </button>
          <button type="submit" style={{ padding: 10, fontWeight: "bold" }}>
            Create Live Poll
          </button>
        </form>
      ) : pollData ? (
        <div>
          <h3>{pollData.question}</h3>
          <p style={{ fontSize: 12, color: "#666" }}>Share URL: {window.location.href}</p>
          {pollData.options.map((opt) => {
            const pct = totalVotes ? Math.round((opt.votes / totalVotes) * 100) : 0;
            return (
              <div key={opt.id} style={{ marginBottom: 12 }}>
                <button
                  onClick={() => castVote(opt.id)}
                  style={{ width: "100%", textAlign: "left", padding: 10, cursor: "pointer" }}
                >
                  {opt.text} — <strong>{opt.votes} votes ({pct}%)</strong>
                </button>
              </div>
            );
          })}
          <button
            onClick={() => {
              window.location.hash = "";
              setPollId("");
              setPollData(null);
              setQuestion("");
              setOptions(["", ""]);
            }}
            style={{ padding: 8, marginTop: 8 }}
          >
            Create Another Poll
          </button>
        </div>
      ) : (
        <p>Loading poll...</p>
      )}
    </div>
  );
}
