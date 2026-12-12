import dotenv from 'dotenv';
dotenv.config({ path: new URL('../../.env', import.meta.url) });
import express from 'express';
import pg from 'pg';
import { Ollama } from 'ollama';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 5000, max: 3 });
const client = new Ollama({ host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434' });
const app = express();
app.use(express.json({ limit: '16kb' }));

const tools = [{ type: 'function', function: { name: 'search_books', description: 'Искать книги по названию, автору или жанру. Для пустых фильтров передайте пустые строки.', parameters: { type: 'object', properties: { title: { type: 'string' }, author: { type: 'string' }, genre: { type: 'string' } }, required: ['title', 'author', 'genre'] } } }];

async function searchBooks(args) {
  // ВАЖНО: проверяем типы, собираем только фиксированный SELECT с параметрами и лимитом; текст модели не становится SQL.
  if (!args || ['title', 'author', 'genre'].some(key => typeof args[key] !== 'string' || args[key].length > 100)) throw new Error('Фильтры должны быть строками длиной до 100 символов.');
  const result = await pool.query({
    text: 'SELECT id, title, author, genre, published_year FROM books WHERE ($1 = \'\' OR title ILIKE $2) AND ($3 = \'\' OR author ILIKE $4) AND ($5 = \'\' OR genre ILIKE $6) ORDER BY title LIMIT 20',
    values: [args.title, `%${args.title}%`, args.author, `%${args.author}%`, args.genre, `%${args.genre}%`]
  });
  return result.rows;
}

async function runAgent(question) {
  const messages = [{ role: 'system', content: 'Ты библиотечный помощник. Ищи книги инструментом, если вопрос касается каталога. Отвечай кратко по-русски только по результатам базы; если книг нет, скажи об этом.' }, { role: 'user', content: question }];
  // ВАЖНО: модель выбирает инструмент из описания, приложение возвращает его результат, всего не более 5 циклов.
  for (let step = 0; step < 5; step++) {
    const response = await client.chat({ model: process.env.OLLAMA_MODEL || 'llama3.2:3b', messages, tools, stream: false, options: { temperature: 0, num_predict: 350, ...(process.env.OLLAMA_NUM_GPU !== undefined ? { num_gpu: Number(process.env.OLLAMA_NUM_GPU) } : {}) } });
    messages.push(response.message);
    if (!response.message.tool_calls?.length) return response.message.content || 'Нет ответа.';
    for (const call of response.message.tool_calls) {
      let result;
      try {
        if (call.function.name !== 'search_books') throw new Error('Неизвестный инструмент');
        result = { success: true, books: await searchBooks(call.function.arguments) };
      } catch (error) { result = { success: false, error: error.message }; }
      messages.push({ role: 'tool', tool_name: call.function.name, content: JSON.stringify(result) });
    }
  }
  return 'Достигнут лимит в 5 шагов. Попробуйте уточнить вопрос.';
}

app.post('/api/chat', async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== 'string' || !message.trim() || message.length > 1000) return res.status(400).json({ error: 'Введите вопрос длиной до 1000 символов.' });
  try { res.json({ answer: await runAgent(message.trim()) }); }
  catch (error) { res.status(503).json({ error: `Не удалось обратиться к агенту или базе: ${error.message}` }); }
});
const port = Number(process.env.LIBRARY_PORT) || 3001;
app.listen(port, () => console.log(`API: http://localhost:${port}`));
