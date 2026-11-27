FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

# 后端将填写完成的单据 SVG 渲染为 PNG；安装中文字体，避免导出图片中文变方框。
RUN apk add --no-cache wget su-exec fontconfig font-noto-cjk && fc-cache -f

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh && mkdir -p /app/uploads && chown -R node:node /app

EXPOSE 3000
# 以 root 启动入口脚本修正挂载卷属主，再降权为 node 运行
ENTRYPOINT ["/app/entrypoint.sh"]
