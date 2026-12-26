FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1
# inside the container only; docker-compose publishes the port on this PC alone
ENV HOST=0.0.0.0

COPY requirements.txt .

RUN python -m pip install --no-cache-dir -r requirements.txt

RUN mkdir app
WORKDIR /app
COPY . /app

EXPOSE 8000

# No browser needed — the scraper talks to Instagram's own web and app APIs over plain HTTP.
CMD ["python", "run.py"]
