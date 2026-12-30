export function readBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function parseMultipart(body, contentType) {
  const m = /boundary=([^;]+)/.exec(contentType || "");
  if (!m) return [];
  const boundary = "--" + m[1].trim().replace(/^"|"$/g, "");
  const buf = Buffer.from(body);
  const search = Buffer.from(boundary);
  const pos = buf.indexOf(search);
  if (pos === -1) return [];
  const parts = [];
  let cursor = pos + search.length;
  const delim = Buffer.concat([Buffer.from("\r\n"), search]);
  while (true) {
    if (buf.subarray(cursor, cursor + 2).toString() === "--") break;
    let hStart = cursor;
    if (buf.subarray(hStart, hStart + 2).toString() === "\r\n") hStart += 2;
    const headerEnd = buf.indexOf("\r\n\r\n", hStart);
    if (headerEnd === -1) break;
    const headers = buf.subarray(hStart, headerEnd).toString("utf8");
    const contentStart = headerEnd + 4;
    const nextDelim = buf.indexOf(delim, contentStart);
    if (nextDelim === -1) break;
    const data = buf.subarray(contentStart, nextDelim);
    const nameM = /name="([^"]*)"/.exec(headers);
    const fileM = /filename="([^"]*)"/.exec(headers);
    const typeM = /Content-Type:\s*([^\r\n]+)/i.exec(headers);
    parts.push({
      name: nameM && nameM[1],
      filename: fileM && fileM[1],
      contentType: typeM ? typeM[1].trim() : "application/octet-stream",
      data,
    });
    cursor = nextDelim + delim.length;
  }
  return parts;
}

export function sendJson(res, status, body, extraHeaders = null) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(body));
}

export function error(res, status, message) {
  sendJson(res, status, { message });
}
