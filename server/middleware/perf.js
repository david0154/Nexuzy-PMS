// Response compression for the PMS API and static files.
//
// The staff screens load one JavaScript file that is several hundred KB, and
// list endpoints (rooms, folios, reservations) return JSON that grows with the
// hotel. On a hotel LAN, and on a phone that opens the app over Wi-Fi, sending
// that text uncompressed is the slowest part of opening a screen. zlib is part
// of Node, so this needs no new package.
//
// Only text-like bodies are compressed. A stream (Server-Sent Events), a file
// range request and a body smaller than 1 KB are passed through untouched.

const zlib = require('zlib');

const MIN_BYTES = 1024;
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|xml|manifest\+json)|image\/svg\+xml)/i;
// Live event streams and download bodies must keep byte-exact framing.
const NEVER = /^(?:text\/event-stream|multipart\/|application\/octet-stream|application\/zip)/i;

module.exports = function perfCompression(req, res, next) {
  const accept = String(req.headers['accept-encoding'] || '').toLowerCase();
  const encoding = /\bgzip\b/.test(accept) ? 'gzip' : (/\bdeflate\b/.test(accept) ? 'deflate' : null);
  // A HEAD response has no body, and a Range request must return exact bytes.
  if (!encoding || req.method === 'HEAD' || req.headers.range) return next();

  const originalWrite = res.write;
  const originalEnd = res.end;
  let buffering = false;
  let passthrough = false;
  let chunks = [];
  let total = 0;

  function isCompressible() {
    if (res.getHeader('Content-Encoding')) return false;
    const type = String(res.getHeader('Content-Type') || '');
    if (!type || NEVER.test(type)) return false;
    return COMPRESSIBLE.test(type);
  }

  function sendPlainBuffered() {
    const body = chunks;
    chunks = [];
    buffering = false;
    passthrough = true;
    for (const chunk of body) originalWrite.call(res, chunk);
  }

  res.write = function (chunk, chunkEncoding, callback) {
    if (passthrough || chunk === null || chunk === undefined) {
      return originalWrite.call(res, chunk, chunkEncoding, callback);
    }
    if (!buffering) {
      // Decide once: either the whole body is held back, or it flows straight
      // through. This keeps an event stream from waiting for an end that never
      // comes.
      if (!isCompressible()) {
        passthrough = true;
        return originalWrite.call(res, chunk, chunkEncoding, callback);
      }
      buffering = true;
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof chunkEncoding === 'string' ? chunkEncoding : 'utf8');
    chunks.push(buffer);
    total += buffer.length;
    if (typeof callback === 'function') callback();
    return true;
  };

  res.end = function (chunk, chunkEncoding, callback) {
    if (typeof chunk === 'function') {
      callback = chunk;
      chunk = null;
      chunkEncoding = undefined;
    }
    if (typeof chunkEncoding === 'function') callback = chunkEncoding;

    if (chunk !== null && chunk !== undefined && !passthrough) {
      // Route the last chunk through the same decision as write().
      res.write(chunk, typeof chunkEncoding === 'string' ? chunkEncoding : undefined);
      chunk = null;
    }

    if (!buffering) {
      if (chunk !== null && chunk !== undefined) return originalEnd.call(res, chunk, chunkEncoding, callback);
      return originalEnd.call(res, chunkEncoding, callback);
    }

    const body = Buffer.concat(chunks);
    chunks = [];
    buffering = false;

    if (body.length < MIN_BYTES) {
      res.setHeader('Content-Length', String(body.length));
      return originalEnd.call(res, body, callback);
    }

    const compress = encoding === 'gzip' ? zlib.gzip : zlib.deflate;
    compress(body, { level: 6 }, (err, out) => {
      if (err || !out || !out.length) {
        res.setHeader('Content-Length', String(body.length));
        return originalEnd.call(res, body, callback);
      }
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Vary', 'Accept-Encoding');
      // The ETag describes the old, uncompressed body.
      res.removeHeader('ETag');
      res.setHeader('Content-Length', String(out.length));
      originalEnd.call(res, out, callback);
    });
  };

  next();
};
