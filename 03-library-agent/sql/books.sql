CREATE TABLE IF NOT EXISTS books (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  genre TEXT NOT NULL,
  published_year INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS books_title_author_unique ON books (title, author);

INSERT INTO books (title, author, genre, published_year) VALUES
  ('Мастер и Маргарита', 'Михаил Булгаков', 'Роман', 1967),
  ('Преступление и наказание', 'Фёдор Достоевский', 'Роман', 1866),
  ('Пикник на обочине', 'Аркадий и Борис Стругацкие', 'Научная фантастика', 1972),
  ('Дюна', 'Фрэнк Герберт', 'Научная фантастика', 1965),
  ('Маленький принц', 'Антуан де Сент-Экзюпери', 'Сказка', 1943)
ON CONFLICT (title, author) DO NOTHING;
