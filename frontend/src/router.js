/** History API: одна HTML-страница, читаемые URL /posts/42 и /users/rimashi. */
export const routes = {
  home: '/',
  feed: '/posts',
  following: '/following',
  bookmarks: '/bookmarks',
  mine: '/my-posts',
  offline: '/offline',
  editor: '/editor',
  login: '/login',
  register: '/register',
  settings: '/settings',
  coauthorship: '/coauthorship',
  moderation: '/moderation',
};

export function resolve(pathname) {
  const pathnameOnly = String(pathname || '/').split(/[?#]/)[0];
  const path = pathnameOnly.replace(/\/+$/, '') || '/';

  if (path === '/admin') return { page: 'moderation' };
  if (path === '/') return { page: 'home' };
  const known = Object.entries(routes).find(([, url]) => url === path);
  if (known) return { page: known[0] };

  const work = path.match(/^\/editor\/(\d+)$/);
  if (work) return { page: 'editor', id: work[1] };

  const article = path.match(/^\/posts\/(\d+)$/);
  if (article) return { page: 'article', id: article[1] };

  const author = path.match(/^\/users\/([^/]+)$/);
  if (author) return { page: 'profile', name: decodeURIComponent(author[1]) };

  return { page: 'notfound' };
}

let routeChanged = () => {};
let lastPath = "";
export function replaceEditorPath(id) {
  if (typeof location === "undefined" || location.pathname !== "/editor") return;
  const path = `/editor/${Number(id)}`;
  history.replaceState(null, "", path);
  lastPath = location.pathname;
}

export function startRouter(callback) {
  routeChanged = callback;
  lastPath = location.pathname;
  window.addEventListener('popstate', () => {
    if (location.pathname === lastPath) return; // native fragment navigation: keep DOM and scroll
    lastPath = location.pathname;
    routeChanged(resolve(location.pathname));
  });
  const callbackForNavigation = routeChanged;
  routeChanged = route => { lastPath = location.pathname; callbackForNavigation(route); };

  // Переход со старых ссылок вида #post/42 и #profile/maxim.
  const legacy = location.hash.slice(1);
  let newPath = null;
  if (legacy.startsWith('post/')) newPath = '/posts/' + legacy.slice(5);
  else if (legacy.startsWith('profile/')) newPath = '/users/' + encodeURIComponent(legacy.slice(8));
  else if (routes[legacy]) newPath = routes[legacy];
  if (newPath) history.replaceState(null, '', newPath);

  routeChanged(resolve(location.pathname));
}

export function navigate(path, { replace = false } = {}) {
  if (!path.startsWith('/')) throw new Error('Внутренний маршрут должен начинаться с /.');

  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);

  routeChanged(resolve(location.pathname));
  if (!location.hash) window.scrollTo({top:0,left:0,behavior:'instant'});
}
