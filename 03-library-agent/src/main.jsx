import React from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function App() {
  const [messages, setMessages] = React.useState([]);
  const [question, setQuestion] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function send(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setMessages(current => [...current, { role: 'Вы', text }]); setQuestion(''); setBusy(true);
    try {
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
      const data = await response.json();
      setMessages(current => [...current, { role: 'Агент', text: response.ok ? data.answer : data.error }]);
    } catch { setMessages(current => [...current, { role: 'Агент', text: 'Не удалось подключиться к серверу.' }]); }
    finally { setBusy(false); }
  }
  return <main><h1>Каталог библиотеки</h1><p>Задайте вопрос о книгах в базе.</p><section aria-live="polite">{messages.map((item, i) => <p key={i}><strong>{item.role}:</strong> {item.text}</p>)}{busy && <p>Ищу ответ…</p>}</section><form onSubmit={send}><input value={question} onChange={event => setQuestion(event.target.value)} placeholder="Например: какие есть фантастические книги?" maxLength="1000" /><button disabled={busy || !question.trim()}>Отправить</button></form></main>;
}

createRoot(document.getElementById('root')).render(<App />);
