import dotenv from 'dotenv';
dotenv.config({ path: new URL('../../.env', import.meta.url) });
import express from 'express';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import { Ollama } from 'ollama';

const app = express();
app.use(express.json({ limit: '32kb' }));
app.use('/reports', express.static(resolve('reports')));
const client = new Ollama({ host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434' });
const tools = [{ type: 'function', function: { name: 'create_excel', description: 'Создать Excel-отчёт с названием, столбцами и строками.', parameters: { type: 'object', properties: { title: { type: 'string' }, columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } } }, required: ['title', 'columns', 'rows'] } } }];

async function createExcel(args) {
  // ВАЖНО: проверяем аргументы и размеры до создания файла — данные модели считаются недоверенными.
  if (!args || typeof args.title !== 'string' || !args.title.trim() || args.title.length > 120 || !Array.isArray(args.columns) || !args.columns.length || args.columns.length > 20 || args.columns.some(c => typeof c !== 'string' || !c.trim()) || !Array.isArray(args.rows) || args.rows.length > 500) throw new Error('Нужны название, 1–20 столбцов и не более 500 строк.');
  if (args.rows.some(row => !Array.isArray(row) || row.length !== args.columns.length || row.some(v => !['string','number','boolean'].includes(typeof v) && v !== null || typeof v === 'number' && !Number.isFinite(v)))) throw new Error('Строки должны содержать по одной простой ячейке на каждый столбец.');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Отчёт');
  sheet.addRow([args.title]); sheet.mergeCells(1, 1, 1, args.columns.length); sheet.getRow(1).font = { bold: true, size: 15 };
  sheet.addRow(args.columns); sheet.getRow(2).font = { bold: true }; args.rows.forEach(row => sheet.addRow(row));
  sheet.columns.forEach(column => { column.width = 22; });
  await mkdir(resolve('reports'), { recursive: true });
  const filename = `${randomUUID()}.xlsx`;
  await book.xlsx.writeFile(resolve('reports', filename));
  return { filename, rows: args.rows.length, url: `/reports/${filename}` };
}

async function runAgent(question) {
  const messages = [{ role: 'system', content: 'Ты помощник для Excel-отчётов. Если просят создать файл, обязательно вызови create_excel. Не печатай JSON вместо вызова. После результата кратко ответь по-русски.' }, { role: 'user', content: question }];
  // ВАЖНО: цикл соединяет решение модели, вызов функции приложения и результат; ограничен пятью шагами.
  for (let step = 0; step < 5; step++) {
    const response = await client.chat({ model: process.env.OLLAMA_MODEL || 'llama3.2:3b', messages, tools, stream: false, options: { temperature: 0, num_predict: 400, ...(process.env.OLLAMA_NUM_GPU !== undefined ? { num_gpu: Number(process.env.OLLAMA_NUM_GPU) } : {}) } });
    messages.push(response.message);
    if (!response.message.tool_calls?.length) return { answer: response.message.content || 'Нет ответа.', reports: [] };
    const reports = [];
    for (const call of response.message.tool_calls) {
      let result;
      try { if (call.function.name !== 'create_excel') throw new Error('Неизвестный инструмент'); result = { success: true, ...await createExcel(call.function.arguments) }; reports.push(result); }
      catch (error) { result = { success: false, error: error.message }; }
      messages.push({ role: 'tool', tool_name: call.function.name, content: JSON.stringify(result) });
    }
    if (step === 4) return { answer: 'Достигнут лимит в 5 шагов.', reports };
  }
}

app.post('/api/chat', async (req, res) => {
  const question = req.body?.message;
  if (typeof question !== 'string' || !question.trim() || question.length > 2000) return res.status(400).json({ error: 'Передайте непустой вопрос длиной до 2000 символов.' });
  try { res.json(await runAgent(question.trim())); }
  catch (error) { res.status(503).json({ error: `Не удалось получить ответ: ${error.message}` }); }
});
const port = Number(process.env.EXCEL_PORT) || 3000;
app.listen(port, () => console.log(`Сервер: http://localhost:${port}`));
