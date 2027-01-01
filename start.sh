#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js，请先安装 Node.js 18 及以上版本。"
  exit 1
fi
if [ ! -d "node_modules/express" ]; then
  echo "正在安装依赖…"
  npm install --registry=https://registry.npmmirror.com --no-audit --no-fund || exit 1
fi
exec node server/index.js "$@"
