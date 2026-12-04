import { test as base } from "@playwright/test";
import { VITE_PORT } from "./ports";

export { expect, type Locator, type Page } from "@playwright/test";

type TestWindow = Window & { __kwCloseWebSockets?: () => Promise<void> };

export const test = base.extend({
  // each parallel worker has its own Vite server and backend (playwright.config.ts)
  baseURL: async ({}, use, testInfo) => {
    await use(`http://127.0.0.1:${VITE_PORT + testInfo.parallelIndex}`);
  },
  context: async ({ context }, use) => {
    await context.addInitScript(() => {
      const sockets = new Set<WebSocket>();
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class extends NativeWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (new URL(this.url).pathname !== "/kw-ws") return;
          sockets.add(this);
          this.addEventListener("close", () => sockets.delete(this), { once: true });
        }
      };
      (window as TestWindow).__kwCloseWebSockets = async () => {
        await Promise.all([...sockets].map((socket) => new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("WebSocket teardown timed out: " + socket.url)), 5_000);
          socket.addEventListener("close", (event) => {
            clearTimeout(timeout);
            if (event.wasClean) resolve();
            else reject(new Error("WebSocket teardown was unclean: " + socket.url));
          }, { once: true });
          socket.close(1000, "test finished");
        })));
      };
    });
    await use(context);
    // Disposing the context cuts off sockets with replies still in flight,
    // causing Vite's proxy to log EPIPE/ECONNRESET. Complete the close handshake
    // in every remaining page (including popups) before the context goes away.
    await Promise.all(context.pages().map((page) => page.evaluate(async () => {
      await (window as TestWindow).__kwCloseWebSockets?.();
    })));
  },
});
