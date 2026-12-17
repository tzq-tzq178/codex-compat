#!/usr/bin/env node
/**
 * A server that accepts a request and then does nothing at all.
 *
 * It exists so CI can freeze the idle-timeout behaviour with a real socket
 * instead of a mocked timer: the unit suite drives one of these in-process
 * (tests/timeout.test.ts), and the acceptance job needs the same thing from the
 * outside, where the CLI is a separate process.
 *
 * Usage: node scripts/stalling-server.mjs [port]   (default 8791)
 * It prints a single line `listening on <port>` once the socket is up, and
 * exits after 60 seconds so a hung CI job cannot outlive the step.
 */
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 8791);

const server = createServer((request) => {
  // The request is deliberately left unanswered: no headers, no body, no end.
  // Touching `request` at all would start the parser, so only the URL is read.
  void request.url;
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`listening on ${server.address().port}\n`);
});

// Never keep a CI runner waiting forever.
const giveUp = setTimeout(() => {
  server.close(() => process.exit(0));
}, 60_000);
giveUp.unref();
