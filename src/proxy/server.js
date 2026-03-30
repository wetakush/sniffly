const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const url = require('url');
const { EventEmitter } = require('events');

// Disable TLS verification for outbound proxy connections to upstream servers
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

class ProxyServer extends EventEmitter {
  constructor(certManager) {
    super();
    this.certManager = certManager;
    this.server = null;
    this.port = 8888;
    this.interceptEnabled = false;
    this.interceptQueue = [];
    this.requestCounter = 0;
    this.pendingIntercepts = new Map();
  }

  start(port) {
    this.port = port || 8888;

    this.server = http.createServer((req, res) => {
      this._handleHttpRequest(req, res);
    });

    this.server.on('connect', (req, clientSocket, head) => {
      this._handleConnect(req, clientSocket, head);
    });

    // WebSocket upgrade on HTTP proxy
    this.server.on('upgrade', (req, socket, head) => {
      this._handleWsUpgrade(req, socket, head, false);
    });

    this.server.on('error', (err) => {
      this.emit('error', err);
    });

    return new Promise((resolve, reject) => {
      this.server.listen(this.port, '127.0.0.1', () => {
        this.emit('started', this.port);
        resolve(this.port);
      });
      this.server.once('error', reject);
    });
  }

  stop() {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  setIntercept(enabled) {
    this.interceptEnabled = enabled;
    if (!enabled) {
      // Forward all queued requests
      for (const [id, pending] of this.pendingIntercepts) {
        pending.resolve({ action: 'forward' });
      }
      this.pendingIntercepts.clear();
    }
  }

  forwardIntercepted(id, modifiedRaw) {
    const pending = this.pendingIntercepts.get(id);
    if (pending) {
      this.pendingIntercepts.delete(id);
      pending.resolve({ action: 'forward', modified: modifiedRaw });
    }
  }

  dropIntercepted(id) {
    const pending = this.pendingIntercepts.get(id);
    if (pending) {
      this.pendingIntercepts.delete(id);
      pending.resolve({ action: 'drop' });
    }
  }

  async sendRequest(rawRequest) {
    return new Promise((resolve, reject) => {
      try {
        const parsed = this._parseRawRequest(rawRequest);
        const isHttps = parsed.protocol === 'https:';
        const mod = isHttps ? https : http;

        const options = {
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: parsed.path,
          method: parsed.method,
          headers: parsed.headers,
          rejectUnauthorized: false
        };

        const req = mod.request(options, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            const responseData = {
              statusCode: res.statusCode,
              statusMessage: res.statusMessage,
              headers: res.headers,
              body: body.toString('utf8')
            };
            resolve(responseData);
          });
        });

        req.on('error', (err) => reject(err));
        req.setTimeout(30000, () => {
          req.destroy(new Error('Request timeout'));
        });

        if (parsed.body) {
          req.write(parsed.body);
        }
        req.end();
      } catch (err) {
        reject(err);
      }
    });
  }

  // ---- WebSocket upgrade handler ----
  _handleWsUpgrade(clientReq, clientSocket, head, isHttps, hostname, remotePort) {
    const requestId = ++this.requestCounter;

    let targetHost, targetPort, targetPath, protocol;

    if (isHttps) {
      targetHost = hostname;
      targetPort = remotePort;
      targetPath = clientReq.url;
      protocol = 'wss';
    } else {
      const parsed = url.parse(clientReq.url);
      targetHost = parsed.hostname || clientReq.headers.host;
      targetPort = parsed.port || 80;
      targetPath = parsed.path;
      protocol = 'ws';
    }

    const requestData = {
      id: requestId,
      method: 'WS',
      url: `${protocol}://${targetHost}${targetPath}`,
      host: targetHost,
      path: targetPath,
      httpVersion: clientReq.httpVersion,
      headers: { ...clientReq.headers },
      body: '',
      timestamp: Date.now(),
      protocol: protocol,
      raw: `GET ${targetPath} HTTP/1.1\r\n` +
           Object.entries(clientReq.headers).map(([k,v]) => `${k}: ${v}`).join('\r\n') +
           '\r\n\r\n'
    };

    this.emit('request', requestData);

    // Build the upgrade request to upstream
    const upstreamOpts = {
      hostname: targetHost,
      port: targetPort,
      path: targetPath,
      method: 'GET',
      headers: { ...clientReq.headers },
      rejectUnauthorized: false
    };

    // Remove proxy-specific headers
    delete upstreamOpts.headers['proxy-connection'];

    const mod = isHttps ? https : http;
    const upstreamReq = mod.request(upstreamOpts);

    upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      // Build the 101 response to send back to client
      let responseHead = `HTTP/1.1 101 ${upstreamRes.statusMessage || 'Switching Protocols'}\r\n`;
      for (const [key, val] of Object.entries(upstreamRes.headers)) {
        if (Array.isArray(val)) {
          val.forEach(v => { responseHead += `${key}: ${v}\r\n`; });
        } else {
          responseHead += `${key}: ${val}\r\n`;
        }
      }
      responseHead += '\r\n';

      clientSocket.write(responseHead);
      if (upstreamHead && upstreamHead.length) {
        clientSocket.write(upstreamHead);
      }

      // Pipe bidirectionally
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);

      this.emit('response', {
        id: requestId,
        statusCode: 101,
        statusMessage: 'WebSocket Connected',
        headers: upstreamRes.headers,
        body: '',
        size: 0,
        time: Date.now() - requestData.timestamp
      });

      upstreamSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
      upstreamSocket.on('close', () => clientSocket.destroy());
      clientSocket.on('close', () => upstreamSocket.destroy());
    });

    upstreamReq.on('error', (err) => {
      this.emit('response', {
        id: requestId,
        statusCode: 502,
        statusMessage: 'WS Error',
        headers: {},
        body: err.message,
        size: 0,
        time: Date.now() - requestData.timestamp,
        error: true
      });
      clientSocket.destroy();
    });

    upstreamReq.end();
  }

  // ---- HTTP proxy ----
  _handleHttpRequest(clientReq, clientRes) {
    const requestId = ++this.requestCounter;
    const startTime = Date.now();

    const parsedUrl = url.parse(clientReq.url);
    const hostname = parsedUrl.hostname || clientReq.headers.host;
    const port = parsedUrl.port || 80;
    const reqPath = parsedUrl.path;

    let requestBody = '';
    clientReq.on('data', (chunk) => { requestBody += chunk; });

    clientReq.on('end', async () => {
      const requestData = {
        id: requestId,
        method: clientReq.method,
        url: clientReq.url,
        host: hostname,
        path: reqPath,
        httpVersion: clientReq.httpVersion,
        headers: { ...clientReq.headers },
        body: requestBody,
        timestamp: Date.now(),
        protocol: 'http'
      };

      const rawRequest = this._buildRawRequest(requestData);
      requestData.raw = rawRequest;

      this.emit('request', requestData);

      if (this.interceptEnabled) {
        const interceptResult = await this._waitForIntercept(requestId, requestData);
        if (interceptResult.action === 'drop') {
          // Silent drop — just close the connection, no error page
          this.emit('response', { id: requestId, dropped: true });
          try { clientRes.socket.destroy(); } catch (e) { /* */ }
          return;
        }
        if (interceptResult.modified) {
          const modified = this._parseRawRequest(interceptResult.modified);
          requestData.method = modified.method;
          requestData.headers = modified.headers;
          requestData.body = modified.body;
          requestData.path = modified.path;
        }
      }

      const proxyOptions = {
        hostname: hostname,
        port: port,
        path: reqPath,
        method: requestData.method,
        headers: requestData.headers
      };

      delete proxyOptions.headers['proxy-connection'];

      const proxyReq = http.request(proxyOptions, (proxyRes) => {
        const chunks = [];
        proxyRes.on('data', (chunk) => chunks.push(chunk));
        proxyRes.on('end', () => {
          const body = Buffer.concat(chunks);
          const elapsed = Date.now() - startTime;

          const relayHeaders = {};
          for (const [key, val] of Object.entries(proxyRes.headers)) {
            if (key.toLowerCase() === 'transfer-encoding') continue;
            relayHeaders[key] = val;
          }
          relayHeaders['content-length'] = body.length;

          const responseData = {
            id: requestId,
            statusCode: proxyRes.statusCode,
            statusMessage: proxyRes.statusMessage,
            headers: { ...proxyRes.headers },
            body: body.toString('utf8'),
            size: body.length,
            time: elapsed,
            raw: this._buildRawResponse(proxyRes.statusCode, proxyRes.statusMessage, proxyRes.headers, body.toString('utf8'))
          };

          this.emit('response', responseData);

          try {
            clientRes.writeHead(proxyRes.statusCode, relayHeaders);
            clientRes.end(body);
          } catch (e) { /* client disconnected */ }
        });
      });

      proxyReq.on('error', (err) => {
        const elapsed = Date.now() - startTime;
        this.emit('response', {
          id: requestId,
          statusCode: 502,
          statusMessage: 'Proxy Error',
          headers: {},
          body: err.message,
          size: 0,
          time: elapsed,
          error: true
        });
        try {
          clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
          clientRes.end(`Proxy Error: ${err.message}`);
        } catch (e) { /* client disconnected */ }
      });

      proxyReq.setTimeout(30000, () => {
        proxyReq.destroy(new Error('Upstream timeout'));
      });

      if (requestData.body) {
        proxyReq.write(requestData.body);
      }
      proxyReq.end();
    });
  }

  // ---- CONNECT tunnel ----
  _handleConnect(req, clientSocket, head) {
    const [hostname, port] = req.url.split(':');
    const remotePort = parseInt(port) || 443;

    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');

    if (this.certManager) {
      this._handleHttpsMitm(hostname, remotePort, clientSocket, head);
    } else {
      const serverSocket = net.connect(remotePort, hostname, () => {
        if (head && head.length) serverSocket.write(head);
        clientSocket.pipe(serverSocket);
        serverSocket.pipe(clientSocket);
      });
      serverSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => serverSocket.destroy());
    }
  }

  // ---- HTTPS MITM ----
  _handleHttpsMitm(hostname, remotePort, clientSocket, head) {
    try {
      const hostCert = this.certManager.getCertForHost(hostname);

      const internalServer = http.createServer();

      internalServer.on('request', (clientReq, clientRes) => {
        const requestId = ++this.requestCounter;
        const startTime = Date.now();

        let requestBody = '';
        clientReq.on('data', (chunk) => { requestBody += chunk; });

        clientReq.on('end', async () => {
          const requestData = {
            id: requestId,
            method: clientReq.method,
            url: `https://${hostname}${clientReq.url}`,
            host: hostname,
            path: clientReq.url,
            httpVersion: clientReq.httpVersion,
            headers: { ...clientReq.headers },
            body: requestBody,
            timestamp: Date.now(),
            protocol: 'https'
          };

          requestData.raw = this._buildRawRequest(requestData);
          this.emit('request', requestData);

          if (this.interceptEnabled) {
            const interceptResult = await this._waitForIntercept(requestId, requestData);
            if (interceptResult.action === 'drop') {
              // Silent drop
              this.emit('response', { id: requestId, dropped: true });
              try { clientRes.socket.destroy(); } catch (e) { /* */ }
              return;
            }
            if (interceptResult.modified) {
              const modified = this._parseRawRequest(interceptResult.modified);
              requestData.method = modified.method;
              requestData.headers = modified.headers;
              requestData.body = modified.body;
              requestData.path = modified.path;
            }
          }

          const fwdHeaders = { ...requestData.headers };
          delete fwdHeaders['proxy-connection'];
          delete fwdHeaders['proxy-authorization'];

          const proxyOptions = {
            hostname: hostname,
            port: remotePort,
            path: requestData.path,
            method: requestData.method,
            headers: fwdHeaders,
            rejectUnauthorized: false
          };

          const proxyReq = https.request(proxyOptions, (proxyRes) => {
            const chunks = [];
            proxyRes.on('data', (chunk) => chunks.push(chunk));
            proxyRes.on('end', () => {
              const body = Buffer.concat(chunks);
              const elapsed = Date.now() - startTime;

              const relayHeaders = {};
              for (const [key, val] of Object.entries(proxyRes.headers)) {
                const lk = key.toLowerCase();
                if (lk === 'transfer-encoding') continue;
                relayHeaders[key] = val;
              }
              relayHeaders['content-length'] = body.length;

              const responseData = {
                id: requestId,
                statusCode: proxyRes.statusCode,
                statusMessage: proxyRes.statusMessage,
                headers: { ...proxyRes.headers },
                body: body.toString('utf8'),
                size: body.length,
                time: elapsed,
                raw: this._buildRawResponse(proxyRes.statusCode, proxyRes.statusMessage, proxyRes.headers, body.toString('utf8'))
              };

              this.emit('response', responseData);

              try {
                clientRes.writeHead(proxyRes.statusCode, relayHeaders);
                clientRes.end(body);
              } catch (e) { /* client disconnected */ }
            });
          });

          proxyReq.on('error', (err) => {
            const elapsed = Date.now() - startTime;
            this.emit('response', {
              id: requestId,
              statusCode: 502,
              statusMessage: 'Proxy Error',
              headers: {},
              body: err.message,
              size: 0,
              time: elapsed,
              error: true
            });
            try {
              clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
              clientRes.end(`Proxy Error: ${err.message}`);
            } catch (e) { /* client disconnected */ }
          });

          proxyReq.setTimeout(30000, () => {
            proxyReq.destroy(new Error('Upstream timeout'));
          });

          if (requestData.body) {
            proxyReq.write(requestData.body);
          }
          proxyReq.end();
        });
      });

      // WebSocket upgrade on HTTPS
      internalServer.on('upgrade', (req, socket, head2) => {
        this._handleWsUpgrade(req, socket, head2, true, hostname, remotePort);
      });

      const tlsSocket = new tls.TLSSocket(clientSocket, {
        isServer: true,
        key: hostCert.key,
        cert: hostCert.cert
      });

      internalServer.emit('connection', tlsSocket);

      tlsSocket.on('error', () => { /* ignore TLS errors */ });
      clientSocket.on('error', () => tlsSocket.destroy());

    } catch (err) {
      clientSocket.destroy();
    }
  }

  _waitForIntercept(requestId, requestData) {
    return new Promise((resolve) => {
      this.pendingIntercepts.set(requestId, { resolve, requestData });
      this.emit('intercept', requestData);
    });
  }

  _buildRawRequest(data) {
    let raw = `${data.method} ${data.path || data.url} HTTP/${data.httpVersion || '1.1'}\r\n`;
    for (const [key, val] of Object.entries(data.headers)) {
      raw += `${key}: ${val}\r\n`;
    }
    raw += '\r\n';
    if (data.body) raw += data.body;
    return raw;
  }

  _buildRawResponse(statusCode, statusMessage, headers, body) {
    let raw = `HTTP/1.1 ${statusCode} ${statusMessage}\r\n`;
    for (const [key, val] of Object.entries(headers)) {
      if (Array.isArray(val)) {
        val.forEach(v => { raw += `${key}: ${v}\r\n`; });
      } else {
        raw += `${key}: ${val}\r\n`;
      }
    }
    raw += '\r\n';
    if (body) raw += body;
    return raw;
  }

  _parseRawRequest(raw) {
    const lines = raw.split(/\r?\n/);
    const firstLine = lines[0];
    const parts = firstLine.split(' ');
    const method = parts[0];
    const fullUrl = parts[1];
    const headers = {};
    let bodyStart = -1;

    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === '') {
        bodyStart = i + 1;
        break;
      }
      const colonIdx = lines[i].indexOf(':');
      if (colonIdx > 0) {
        const key = lines[i].substring(0, colonIdx).trim();
        const val = lines[i].substring(colonIdx + 1).trim();
        headers[key.toLowerCase()] = val;
      }
    }

    const body = bodyStart >= 0 && bodyStart < lines.length
      ? lines.slice(bodyStart).join('\r\n')
      : '';

    let parsedUrl;
    try {
      parsedUrl = new URL(fullUrl);
    } catch {
      parsedUrl = new URL('http://' + (headers.host || 'localhost') + fullUrl);
    }

    return {
      method,
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: parsedUrl.pathname + parsedUrl.search,
      headers,
      body
    };
  }
}

module.exports = ProxyServer;
