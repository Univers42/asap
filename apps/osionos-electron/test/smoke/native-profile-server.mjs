// A stand-in remote ASAP server for the profile smoke: one page on loopback, nothing else.
import http from "node:http";

const port = Number(process.argv[2]);
http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>stand-in server</title><p id="here">${req.url}</p>`);
}).listen(port, "127.0.0.1");
