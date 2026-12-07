import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

export type AudioRequest = {
  type: 'audio';
  data: string;
  mimeType?: string;
  lang?: string;
};

type Handler = {
  onAudio: (
    request: AudioRequest,
    reply: (message: Record<string, unknown>) => void,
  ) => void | Promise<void>;
};

/**
 * Tiny JSON-over-WebSocket channel for backend transcription. Audio travels
 * base64-encoded in one text frame; the server replies with {type:'transcript'}.
 */
export function attachWebSocket(server: Server, handler: Handler): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws/audio' });

  wss.on('connection', (socket) => {
    socket.on('message', async (raw) => {
      let request: AudioRequest;
      try {
        request = JSON.parse(raw.toString()) as AudioRequest;
      } catch {
        return socket.send(JSON.stringify({ type: 'error', message: 'invalid JSON' }));
      }
      if (!request || request.type !== 'audio') {
        return socket.send(
          JSON.stringify({ type: 'error', message: 'expected {type:"audio",data,base64}' }),
        );
      }
      try {
        await handler.onAudio(request, (message) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
        });
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify({
              type: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          );
      }
    });
  });

  return wss;
}
