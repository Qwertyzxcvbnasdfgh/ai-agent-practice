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
      setMessages(current => [...current, { role: 'Агент', text: response.ok ? data.answer : data.error, sql: data.sql || 'Не выполнялся.' }]);
    } catch { setMessages(current => [...current, { role: 'Агент', text: 'Не удалось подключиться к серверу.', sql: 'Не выполнялся.' }]); }
    finally { setBusy(false); }
  }
}

createRoot(document.getElementById('root')).render(<App />);
