FROM node:20-bookworm-slim

COPY dist /dist
COPY memlog.js /memlog.js

ENTRYPOINT ["node", "--require", "/memlog.js", "/dist/index.js"]
