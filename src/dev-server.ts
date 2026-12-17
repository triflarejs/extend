import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

const HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Access-Control-Allow-Origin': '*',
};

const PLAIN = 'text/plain; charset=utf-8';

export interface DevServerOptions {
  host: string;
  port: number;
  extensionPath: string;
  getSource: () => string | null;
  getTitle: () => string;
  buildErrorMessage?: () => string;
}

export interface DevServer {
  url: string;
  extensionUrl: string;
  close: () => Promise<void>;
}

export function startDevServer({
  host,
  port,
  extensionPath,
  getSource,
  getTitle,
  buildErrorMessage = () => 'Something went wrong while building. See the build output for details.\n',
}: DevServerOptions): Promise<DevServer> {
  let url = '';
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    for (const [header, value] of Object.entries(HEADERS)) res.setHeader(header, value);
    const send = (status: number, body: string, contentType = PLAIN): void => {
      res.writeHead(status, { 'Content-Type': contentType });
      res.end(body);
    };

    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(405, "That action isn't supported here.");
      return;
    }
    if (pathname === '/' || pathname === '/index.html') {
      send(200, `${getTitle()}\n\n${url}${extensionPath}\n`);
      return;
    }
    if (pathname !== extensionPath) {
      send(404, `Not found. The compiled extension is at ${url}${extensionPath}\n`);
      return;
    }

    const source = getSource();
    if (source === null) {
      send(500, buildErrorMessage());
      return;
    }
    send(200, source, 'application/javascript; charset=utf-8');
  });

  return new Promise((finish, fail) => {
    server.once('error', fail);
    server.listen(port, host, () => {
      const address = server.address();
      const shown = host.includes(':') ? `[${host}]` : host;
      const actualPort = typeof address === 'object' && address !== null ? address.port : port;
      url = `http://${shown}:${actualPort}`;
      finish({
        url,
        extensionUrl: `${url}${extensionPath}`,
        close: () =>
          new Promise<void>((closed) => {
            server.close(() => closed());
            server.closeAllConnections();
          }),
      });
    });
  });
}
