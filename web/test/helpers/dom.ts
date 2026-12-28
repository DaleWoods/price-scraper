/**
 * A browser window for React to draw in, inside a test. It has to be there
 * before React is loaded, so this is imported first.
 */
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost/' });

const target = globalThis as unknown as Record<string, unknown>;
const NAMES = [
  'navigator', 'location', 'history', 'Node', 'Element', 'HTMLElement', 'HTMLIFrameElement', 'DocumentFragment',
  'Event', 'MouseEvent', 'KeyboardEvent', 'FormData', 'File', 'FileReader', 'ResizeObserver', 'getComputedStyle',
];
target.window = dom;
target.document = dom.document;
for (const name of NAMES) {
  Object.defineProperty(globalThis, name, {
    value: (dom as unknown as Record<string, unknown>)[name],
    configurable: true,
    writable: true,
  });
}
// The window's own clock would run on by itself. The test's is the one that is moved along.
Object.assign(dom, {
  setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
  clearInterval: (timer: ReturnType<typeof setInterval>) => clearInterval(timer),
  confirm: () => true,
});
target.IS_REACT_ACT_ENVIRONMENT = true;
