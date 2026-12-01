FROM node:24-bookworm-slim

COPY dist /dist
COPY memlog.js /memlog.js

ENTRYPOINT ["node", "--require", "/memlog.js", "/dist/index.js"]
