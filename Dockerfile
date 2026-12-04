FROM python:3.12-slim

WORKDIR /app
COPY server.py demo_replay.py ./
COPY public ./public

ENV SAVAGE_CLOUD_BRIDGE=1
ENV SAVAGE_ALLOWED_ORIGIN=https://vjeetje.github.io
ENV PORT=8765

EXPOSE 8765

CMD ["python3", "server.py"]
