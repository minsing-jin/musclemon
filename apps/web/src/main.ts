import './styles.css';
import { renderDashboard } from './_vite-pages/dashboard';
import { renderFriendsPage } from './_vite-pages/friends';
import { mountRouter, type RouteMatch } from './router';
import { registerServiceWorker } from './sw-register';

const app = document.querySelector<HTMLDivElement>('#app');

if (app) {
  mountRouter((match: RouteMatch) => {
    switch (match.route) {
      case 'dashboard':
        renderDashboard(app);
        return;
      case 'friends':
        renderFriendsPage(app);
        return;
      case 'friends-battle':
        // Deep-link entry: render the Friends page and immediately raise
        // the battle invitation modal. The page is responsible for
        // restoring `#/friends` on close so the URL stays meaningful.
        renderFriendsPage(app, { autoOpenBattleModal: true });
        return;
      case 'not-found':
        renderNotFound(app, match.path);
        return;
    }
  });
}

registerServiceWorker();

/** Bare-bones 404 view. The dashboard is the only route shipped in this AC. */
function renderNotFound(target: HTMLElement, path: string): void {
  const main = document.createElement('main');
  main.className = 'shell';
  main.setAttribute('role', 'main');

  const eyebrow = document.createElement('p');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = 'Musclemon';

  const title = document.createElement('h1');
  title.textContent = 'Route not found';

  const body = document.createElement('p');
  body.textContent = `No view is registered for ${path}.`;

  const link = document.createElement('a');
  link.className = 'shell__link';
  link.href = '#/dashboard';
  link.textContent = 'Go to dashboard';

  main.append(eyebrow, title, body, link);
  target.replaceChildren(main);
}
