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

async function readOnlyQuery(sql, values = []) {
  const connection = await pool.connect();
  try {
    await connection.query('BEGIN READ ONLY');
    await connection.query("SET LOCAL statement_timeout = '5000ms'");
    const result = await connection.query(sql, values);
    await connection.query('COMMIT');
    return result;
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}

async function getTables() {
  const sql = "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = ANY(current_schemas(false)) AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_schema, table_name";
  const result = await readOnlyQuery(sql);
  return { sql, rows: result.rows };
}

async function describeTable(args) {
  if (!args || typeof args.schema_name !== 'string' || typeof args.table_name !== 'string' || args.schema_name.length > 100 || args.table_name.length > 100) {
    throw new Error('Нужны строковые schema_name и table_name.');
  }
  const sql = 'SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position';
  const result = await readOnlyQuery(sql, [args.schema_name, args.table_name]);
  return { sql, rows: result.rows };
}

async function executeQuery(args) {
  if (!args || typeof args.sql !== 'string' || args.sql.length > 10000) throw new Error('Нужен SELECT длиной до 10000 символов.');
  const query = args.sql.trim().replace(/;$/, '');
  // ВАЖНО: допускаем ровно один SELECT, выполняем его в READ ONLY транзакции и ограничиваем ответ 50 строками.
  if (!/^SELECT\b/i.test(query) || query.includes(';') || /--|\/\*|\*\//.test(query)) throw new Error('Разрешён только один SELECT без комментариев и дополнительных команд.');
  const sql = `SELECT * FROM (${query}) AS agent_result LIMIT 50`;
  const result = await readOnlyQuery(sql);
  return { sql, rows: result.rows, row_count: result.rowCount };
}

function formatRows(rows, sql) {
  if (rows.length === 0) return 'Данных нет.';
  const firstRow = rows[0];
  const values = Object.values(firstRow);
  if (/\bCOUNT\s*\(/i.test(sql) && values.length === 1) return `Количество: ${values[0]}.`;
  const lines = rows.slice(0, 10).map(row => Object.entries(row).map(([column, value]) => `${column}: ${value === null ? 'NULL' : String(value)}`).join('; '));
  if (rows.length > 10) lines.unshift(`Показаны первые 10 строк из ${rows.length}.`);
  return lines.join('\n');
}

const tools = [
  { type: 'function', function: { name: 'get_tables', description: 'Получить список таблиц и представлений доступных схем базы.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'describe_table', description: 'Получить столбцы таблицы по её схеме и имени из get_tables.', parameters: { type: 'object', properties: { schema_name: { type: 'string' }, table_name: { type: 'string' } }, required: ['schema_name', 'table_name'] } } },
  { type: 'function', function: { name: 'execute_query', description: 'Выполнить один SELECT к базе. Приложение ограничит ответ 50 строками.', parameters: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] } } }
];

const handlers = { get_tables: getTables, describe_table: describeTable, execute_query: executeQuery };

async function runAgent(question) {
  if (/^(привет|здравствуйте|здравствуй|добрый день|доброе утро|добрый вечер)[!.? ]*$/iu.test(question)) {
    return { answer: 'Я отвечаю только на вопросы по базе данных.', sql: 'Не выполнялся.' };
  }
  if (/\b(delete|remove|drop|truncate|update|insert|alter|create)\b/i.test(question) || /(удали(?:ть)?|очисти(?:ть)?|измени(?:ть)?|обнови(?:ть)?|создай|создать|добавь|добавить|вставь|вставить)/iu.test(question)) {
    return { answer: 'Не могу изменить или удалить данные: доступ только для чтения.', sql: 'Не выполнялся.' };
  }

  const tableResult = await getTables();
  const tableNames = tableResult.rows.map(row => `${row.table_schema}.${row.table_name}`);
  const knownTables = new Set(tableNames);
  if (/(таблиц|таблицы|таблица)/iu.test(question) && /(какие|список|есть|покажи)/iu.test(question)) {
    return { answer: tableNames.length ? `Таблицы: ${tableNames.join(', ')}.` : 'Данных нет.', sql: tableResult.sql };
  }
  if (tableNames.length === 0) return { answer: 'Данных нет.', sql: tableResult.sql };

  const tableSchemas = [];
  for (const table of tableResult.rows) {
    const description = await describeTable({ schema_name: table.table_schema, table_name: table.table_name });
    tableSchemas.push({ ...table, columns: description.rows });
  }

  const messages = [
    { role: 'system', content: 'Список таблиц и их столбцы из базы уже приложены к вопросу. Для ответа о данных вызови execute_query с одним SELECT. Не меняй данные. Приложение покажет строки результата; не отвечай без вызова инструмента.' },
    { role: 'user', content: `Схема базы: ${JSON.stringify(tableSchemas)}\nВопрос: ${question}` }
  ];
  let lastSql = tableResult.sql;
  let lastRows = tableResult.rows;
  let queryAttempted = false;
  let queryExecuted = false;

  // ВАЖНО: модель выбирает инструмент; приложение проверяет SQL и не даёт выполнить больше одного запроса.
  for (let step = 0; step < 5; step++) {
    const response = await client.chat({ model: process.env.OLLAMA_MODEL || 'llama3.2:3b', messages, tools, stream: false, options: { temperature: 0, num_predict: 250, ...(process.env.OLLAMA_NUM_GPU !== undefined ? { num_gpu: Number(process.env.OLLAMA_NUM_GPU) } : {}) } });
    messages.push(response.message);
    if (!response.message.tool_calls?.length) {
      if (queryExecuted && Array.isArray(lastRows) && lastRows.length === 0) return { answer: 'Данных нет.', sql: lastSql };
      if (!queryExecuted) return { answer: 'Не удалось получить результат из базы данных.', sql: lastSql };
      return { answer: response.message.content || 'Данных нет.', sql: lastSql };
    }
    for (const call of response.message.tool_calls) {
      const name = call.function.name;
      const handler = handlers[name];
      const args = call.function.arguments || {};
      let result;
      try {
        if (!handler) throw new Error(`Неизвестный инструмент: ${name}`);
        if (name === 'execute_query' && queryAttempted) throw new Error('За один вопрос разрешён один SELECT.');
        if (name === 'describe_table' && !knownTables.has(`${args.schema_name}.${args.table_name}`)) throw new Error('Таблица отсутствует в списке get_tables.');
        if (name === 'execute_query') queryAttempted = true;
        result = await handler(args);
        lastSql = result.sql;
        lastRows = result.rows;
        if (name === 'execute_query') queryExecuted = true;
      } catch (error) {
        result = { success: false, error: error.message };
      }
      messages.push({ role: 'tool', tool_name: name, content: JSON.stringify(result) });
      if (name === 'execute_query' && result.success !== false && Array.isArray(result.rows)) return { answer: formatRows(result.rows, result.sql), sql: result.sql };
    }
  }
  return { answer: 'Не удалось получить результат за пять шагов.', sql: lastSql };
}

app.post('/api/chat', async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== 'string' || !message.trim() || message.length > 1000) return res.status(400).json({ error: 'Введите вопрос длиной до 1000 символов.' });
  try {
    res.json(await runAgent(message.trim()));
  } catch (error) {
    res.status(503).json({ error: `Не удалось прочитать базу или получить ответ: ${error.message}`, sql: 'Не выполнен.' });
  }
});

const port = Number(process.env.LIBRARY_PORT) || 3001;
app.listen(port, () => console.log(`API: http://localhost:${port}`));
