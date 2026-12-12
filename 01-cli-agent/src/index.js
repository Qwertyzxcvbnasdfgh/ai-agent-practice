import dotenv from 'dotenv';
dotenv.config({ path: new URL('../../.env', import.meta.url) });
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Ollama } from 'ollama';

const client = new Ollama({ host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434' });
const tools = [
  { type: 'function', function: { name: 'calculator', description: 'Вычислить простое арифметическое выражение.', parameters: { type: 'object', properties: { expression: { type: 'string', description: 'Например: (12 + 3) * 2' } }, required: ['expression'] } } },
  { type: 'function', function: { name: 'current_time', description: 'Получить текущие дату и время.', parameters: { type: 'object', properties: {}, required: [] } } }
];

function calculate(args) {
  // ВАЖНО: принимаем только числа и арифметические знаки — eval не запускает произвольный код.
  if (typeof args.expression !== 'string' || args.expression.length > 80 || !/^[\d\s()+\-*/%.]+$/.test(args.expression)) {
    throw new Error('Выражение может содержать только числа и знаки + - * / % . ( )');
  }
  const tokens = args.expression.match(/\d+(?:\.\d+)?|[()+\-*/%]/g) || [];
  if (tokens.join('').replace(/\s/g, '') !== args.expression.replace(/\s/g, '')) throw new Error('Не удалось разобрать выражение');
  const precedence = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };
  const output = [], ops = [];
  for (const token of tokens) {
    if (/^\d/.test(token)) output.push(Number(token));
    else if (token === '(') ops.push(token);
    else if (token === ')') { while (ops.length && ops.at(-1) !== '(') output.push(ops.pop()); if (ops.pop() !== '(') throw new Error('Скобки не сбалансированы'); }
    else { while (ops.length && precedence[ops.at(-1)] >= precedence[token]) output.push(ops.pop()); ops.push(token); }
  }
  while (ops.length) { const op = ops.pop(); if (op === '(') throw new Error('Скобки не сбалансированы'); output.push(op); }
  const stack = [];
  for (const token of output) {
    if (typeof token === 'number') stack.push(token);
    else { const b = stack.pop(), a = stack.pop(); if (a === undefined || b === undefined) throw new Error('Некорректное выражение'); if ((token === '/' || token === '%') && b === 0) throw new Error('Деление на ноль'); stack.push(({ '+': () => a+b, '-': () => a-b, '*': () => a*b, '/': () => a/b, '%': () => a%b })[token]()); }
  }
  if (stack.length !== 1 || !Number.isFinite(stack[0])) throw new Error('Некорректное выражение');
  return stack[0];
}

const handlers = {
  calculator: calculate,
  current_time: () => new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Qyzylorda' })
};

async function runAgent(question) {
  const messages = [
    { role: 'system', content: 'Отвечай кратко по-русски. Используй инструменты, когда нужны вычисление или текущее время.' },
    { role: 'user', content: question }
  ];
  // ВАЖНО: каждый проход — запрос модели, возможный вызов инструмента и возврат результата; максимум пять шагов.
  for (let step = 0; step < 5; step++) {
    const answer = await client.chat({ model: process.env.OLLAMA_MODEL || 'llama3.2:3b', messages, tools, stream: false, options: { temperature: 0, num_predict: 300, ...(process.env.OLLAMA_NUM_GPU !== undefined ? { num_gpu: Number(process.env.OLLAMA_NUM_GPU) } : {}) } });
    messages.push(answer.message);
    if (!answer.message.tool_calls?.length) return answer.message.content || 'Модель вернула пустой ответ.';
    for (const call of answer.message.tool_calls) {
      const name = call.function.name;
      let result;
      try {
        if (!handlers[name]) throw new Error('Неизвестный инструмент');
        result = { success: true, value: await handlers[name](call.function.arguments || {}) };
      } catch (error) { result = { success: false, error: error.message }; }
      messages.push({ role: 'tool', tool_name: name, content: JSON.stringify(result) });
    }
  }
  return 'Достигнут лимит в 5 шагов. Уточните запрос.';
}

if (!process.env.OLLAMA_MODEL) console.warn('OLLAMA_MODEL не задан; используется llama3.2:3b.');
const rl = readline.createInterface({ input: stdin, output: stdout });
console.log('CLI-агент готов. Введите вопрос или exit для выхода.');
while (true) {
  const question = (await rl.question('Вы: ')).trim();
  if (question.toLowerCase() === 'exit') break;
  if (!question) continue;
  try { console.log(`Агент: ${await runAgent(question)}`); }
  catch (error) { console.error(`Ошибка: ${error.message}. Проверьте, что Ollama запущен и модель скачана.`); }
}
rl.close();
