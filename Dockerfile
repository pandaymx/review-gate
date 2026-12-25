FROM oven/bun:1-alpine

WORKDIR /app

COPY package.json tsconfig.json ./
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY prompts ./prompts
COPY scripts ./scripts

RUN mkdir -p /data && chown -R bun:bun /app /data

USER bun

ENV HOST=0.0.0.0
ENV PORT=48097
ENV DATA_DIR=/data

EXPOSE 48097

CMD ["bun", "run", "bin/review-gate.ts", "serve"]
