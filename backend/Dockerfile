FROM node:20-alpine
RUN apk add --no-cache postgresql16-client gzip
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build
EXPOSE 4000
CMD ["npm", "start"]
