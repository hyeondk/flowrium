// This sandboxed view can only report a browser notification identifier. The
// official page receives no access to Electron, Flowrium, or the user's files.
const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && ['https://chatgpt.com', 'https://www.chatgpt.com'].includes(location.origin)) {
  const eventName = 'flowrium-dots-' + crypto.randomUUID();
  window.addEventListener(eventName, event => {
    if (typeof event.detail === 'string' && /^[a-f0-9]{64}$/.test(event.detail)) {
      ipcRenderer.send('flowrium:dots-web-notification', event.detail);
    }
  });
  contextBridge.executeInMainWorld({ args: [eventName], func: function observeNotifications(signal) {
    const Original = window.Notification;
    if (typeof Original !== 'function') return;
    const onDots = () => location.pathname === '/dots' || location.pathname.startsWith('/dots/');
    async function publish(title, body, tag) {
      // A changed notification with the same tag is an update. Untagged
      // notifications are distinct according to the Notifications API.
      const identity = tag ? JSON.stringify([tag.slice(0, 256), title.slice(0, 256), body.slice(0, 1024)]) : crypto.randomUUID();
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
      if (onDots() && Original.permission === 'granted') {
        const key = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
        window.dispatchEvent(new CustomEvent(signal, { detail: key }));
      }
    }
    window.Notification = new Proxy(Original, {
      construct(target, args, newTarget) {
        const notice = Reflect.construct(target, args, newTarget);
        if (onDots() && Original.permission === 'granted') {
          void publish(notice.title, notice.body, notice.tag).catch(() => {});
        }
        return notice;
      }
    });
    // A foreground page may elect to publish through its service worker
    // registration. Preserve its promise and only mirror a successful request.
    const registration = window.ServiceWorkerRegistration?.prototype;
    if (registration?.showNotification) {
      const show = registration.showNotification;
      registration.showNotification = function (...args) {
        const result = Reflect.apply(show, this, args);
        if (onDots() && Original.permission === 'granted') {
          void result.then(() => {
            const [title, options] = args;
            if (typeof title === 'string') return publish(title, typeof options?.body === 'string' ? options.body : '', typeof options?.tag === 'string' ? options.tag : '');
          }).catch(() => {});
        }
        return result;
      };
    }
  }});
}
