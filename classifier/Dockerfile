FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY classify.py server.py ./
COPY models ./models
ENV PORT=8091
EXPOSE 8091
CMD ["python", "server.py"]
