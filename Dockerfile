FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml README.md ./
COPY app ./app

RUN python -m pip install --upgrade pip \
    && python -m pip install .

COPY . .

# Stamp the image itself: deployments can use a moving tag such as latest.
ARG TGQQ_BUILD_VERSION
RUN printf '%s\n' "$TGQQ_BUILD_VERSION" > app/web/BUILD_VERSION

EXPOSE 8000

CMD ["python", "-m", "app.main"]
