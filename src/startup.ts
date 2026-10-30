import type { Server } from 'node:http';

/** App-specific overrides and project settings take priority over shared shell variables. */
export function selectPort(
  env: NodeJS.ProcessEnv,
  projectEnv: Record<string, string> = {},
): number {
  const raw = env.HANDSFREE_PORT || projectEnv.PORT || env.PORT || '3000';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('HandsFree port must be an integer between 0 and 65535');
  return port;
}

/** Bind the real server directly, retrying nearby ports without a probe/bind race. */
export async function listenAvailable(
  server: Server,
  requestedPort: number,
  attempts = 10,
): Promise<number> {
  for (let offset = 0; offset < attempts && requestedPort + offset <= 65535; offset++) {
    const port = requestedPort + offset;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Could not resolve server port');
      return address.port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      if (offset + 1 < attempts && port < 65535)
        console.warn(`[server] port ${port} is busy; trying ${port + 1}`);
    }
  }
  throw new Error(`No available port near ${requestedPort}; set HANDSFREE_PORT to another port`);
}

export function startupTarget(
  configuredUrl: string | undefined,
  requestedPort: number,
  actualPort: number,
): string {
  const localHud = `http://localhost:${actualPort}/`;
  if (
    !configuredUrl ||
    configuredUrl === `http://localhost:${requestedPort}/` ||
    configuredUrl === 'http://localhost:3000/'
  )
    return localHud;
  return configuredUrl;
}
